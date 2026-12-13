/* 预生成语音包（豆包同款音色）
   - audio/manifest.js 由 tools/tts-gen.ps1 生成：window.AUDIO_PACK = { version, voice, voiceLabel, count, files }
   - files: 归一化文本 -> 相对 audio/ 的文件名；未部署清单或未命中时静默降级为设备语音
   - 归一化规则与生成脚本一致：连续空白折叠为单个空格并去除首尾空白 */
(function (global) {
  'use strict';

  function normalize(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  var AudioPack = {
    ready: false,
    map: null,
    /* 预取队列（YL-MOBILE-AUDIO-UX-FIX-02 重构）：
       - 替换式：每次页面渲染重设队列，只保留当前页面所需内容（防跨页累积）
       - 成功才标 _pfDone；失败不标，队列内有限重试（≤2 次、3 秒退避），
         重试耗尽后留待下次页面渲染自然重试
       - 播放让路：tts:start 暂停预取，tts:end 后 1.2 秒恢复（与正式点读不争抢网络） */
    _pfQueue: [],
    _pfDone: {},
    _pfFail: {},
    _pfPending: [],
    _pfAllowed: false,
    _pfBusy: false,
    _pfPaused: false,
    _pfResumeTimer: null,
    count: 0,
    voice: '',
    voiceLabel: '',
    version: '',

    init: function () {
      var self = this;
      var s = document.createElement('script');
      s.src = 'audio/manifest.js';
      s.onload = function () {
        var m = global.AUDIO_PACK;
        if (m && m.files && typeof m.files === 'object') {
          self.map = m.files;
          self.count = m.count || Object.keys(m.files).length;
          self.voice = m.voice || '';
          self.voiceLabel = m.voiceLabel || m.voice || '';
          self.version = m.version || '';
          self.ready = true;
          /* 首屏可能已在清单加载完成前渲染（如设置页语音卡片），补一次重渲染 */
          if (global.App && typeof global.App.rerender === 'function') {
            try { global.App.rerender(); } catch (e) { /* 忽略 */ }
          }
          /* 清单就绪后冲刷视图登记的预取队列（替换式，见 enqueuePrefetch） */
          if (self._pfPending && self._pfPending.length) {
            var pp = self._pfPending; self._pfPending = [];
            try { self.enqueuePrefetch(pp); } catch (e) { /* 忽略 */ }
          }
        }
      };
      /* 清单不存在（未部署音频包）不算错误，保持降级 */
      s.onerror = function () { };
      document.head.appendChild(s);
    },

    /* 用户是否启用语音包（设置页可关闭，回到设备语音） */
    enabled: function () {
      if (!this.ready || !this.map) return false;
      try {
        return global.Store.data.settings.audioPack !== false;
      } catch (e) {
        return true;
      }
    },

    /* 命中返回相对 URL（含版本参数便于缓存更新），未命中返回 null */
    lookup: function (text) {
      if (!this.enabled()) return null;
      var f = this.map[normalize(text)];
      return f ? ('audio/' + f + '?v=' + encodeURIComponent(this.version)) : null;
    },

    /* 页面范围预取（YL-MOBILE-AUDIO-UX-FIX-02）：
       手势门控 + 串行 + 去重；替换式队列——每次调用重设队列，
       只保留当前学习页面登记的内容（单页上限 16），不累积其他页面。
       不预取全部 1273 条。 */
    enqueuePrefetch: function (texts) {
      var list = (texts || []).slice(0, 16);
      if (!this.ready) {
        /* 清单未就绪：暂存（替换式），onload 后冲刷 */
        this._pfPending = list;
        return list.length;
      }
      var queue = [];
      for (var i = 0; i < list.length; i++) {
        var t = normalize(list[i]);
        if (!t) continue;
        var f = this.map[t];
        if (!f) continue;
        var key = 'audio/' + f;
        if (this._pfDone[key]) continue;
        if (queue.indexOf(key) >= 0) continue;
        queue.push(key);
      }
      /* 替换：丢弃其他页面残留的待取项（正在取的一项不受影响，取完按成功/失败处理） */
      this._pfQueue = queue;
      if (this._pfAllowed && !this._pfPaused) this.drainPrefetch();
      return queue.length;
    },
    drainPrefetch: function () {
      if (!this._pfAllowed || this._pfPaused || this._pfBusy) return;
      var next = this._pfQueue.shift();
      if (!next) return;
      var self = this;
      this._pfBusy = true;
      fetch(next, { cache: 'reload' }).then(function (res) {
        /* 成功响应经 SW fetch 处理器回写运行时缓存（与点读同路径） */
        if (!res.ok) throw new Error('http ' + res.status);
        return res.blob();
      }).then(function () {
        /* 成功才标记完成；失败不标（保留重试资格） */
        self._pfDone[next] = true;
        if (self._pfFail[next]) { delete self._pfFail[next]; }
        self._pfBusy = false;
        self.drainPrefetch();
      }).catch(function () {
        /* 有限重试：队列内补试至多 2 次（3 秒退避）；耗尽后不标完成，
           留待下次页面渲染自然重试 */
        var n = (self._pfFail[next] || 0) + 1;
        self._pfFail[next] = n;
        if (self._pfQueue.indexOf(next) < 0 && n <= 2) self._pfQueue.push(next);
        self._pfBusy = false;
        if (self._pfQueue.length) {
          setTimeout(function () { self.drainPrefetch(); }, 3000);
        }
      });
    },
    armPrefetch: function () {
      this._pfAllowed = true;
      if (!this._pfPaused) this.drainPrefetch();
    },
    /* 播放让路（FIX-02）：点读开始即暂停预取，结束后 1.2 秒恢复——
       预取请求不再与正式音频播放争抢网络（队列说话期间按句暂停/恢复） */
    _pauseForPlayback: function () {
      this._pfPaused = true;
      if (this._pfResumeTimer) { clearTimeout(this._pfResumeTimer); this._pfResumeTimer = null; }
    },
    _resumeAfterPlayback: function () {
      var self = this;
      if (this._pfResumeTimer) clearTimeout(this._pfResumeTimer);
      this._pfResumeTimer = setTimeout(function () {
        self._pfResumeTimer = null;
        self._pfPaused = false;
        self.drainPrefetch();
      }, 1200);
    },

    /* 设置页展示用 */
    describe: function () {
      if (!this.ready) return null;
      return { count: this.count, voiceLabel: this.voiceLabel, version: this.version };
    }
  };

  AudioPack.normalize = normalize;
  global.AudioPack = AudioPack;
  AudioPack.init();
  /* 手势门控：首次用户交互后启动预取（iOS 无手势的网络音频请求可能被拦） */
  try {
    document.addEventListener('pointerdown', function pfArm() {
      document.removeEventListener('pointerdown', pfArm);
      AudioPack.armPrefetch();
    }, false);
  } catch (e) { /* 忽略 */ }
  /* 播放让路（FIX-02）：监听 tts.js 状态事件，点读期间暂停预取、结束后恢复 */
  try {
    document.addEventListener('tts:start', function () { AudioPack._pauseForPlayback(); }, false);
    document.addEventListener('tts:end', function () { AudioPack._resumeAfterPlayback(); }, false);
  } catch (e) { /* 忽略 */ }
})(window);
