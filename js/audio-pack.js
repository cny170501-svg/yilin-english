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
    /* 预取队列（YL-MOBILE-AUDIO-UX-FIX-03：页面批次 + 合并式登记）：
       - 批次隔离：hashchange 递增 _pfGen 并重置当前页登记；旧批次在途请求可自然完成
         （成功记入 _pfDone 避免重复下载），失败不得重入新页面队列，重试定时器不跨页执行
       - 合并式登记：同一页面多个内容区（短语+句型等）合并入队、同文件去重；
         App.rerender 重复登记不增长（_pfGenAdded 去重）；当前页面总量上限 16
       - 成功才标 _pfDone；失败队列内有限重试（≤2 次、3 秒退避）
       - 播放让路：tts:start 暂停预取，tts:end 后 1.2 秒恢复 */
    _pfGen: 1,
    _pfGenCount: 0,
    _pfGenAdded: {},
    _pfQueue: [],
    _pfDone: {},
    _pfFail: {},
    _pfPending: [],
    _pfAllowed: false,
    _pfBusy: false,
    _pfPaused: false,
    _pfResumeTimer: null,
    _pfMaxPerPage: 16,

    /* 页面切换：批次递增，旧页登记与待取队列整体作废（成功缓存 _pfDone 保留） */
    _nextGeneration: function () {
      this._pfGen++;
      this._pfGenCount = 0;
      this._pfGenAdded = {};
      this._pfQueue = [];
      this._pfPending = [];
    },

    /* FIX-04：单元页内部 Tab 切换（words/sentences/grammar/practice，App.rerender
       不触发 hashchange）的显式批次入口——由视图在真正切换到不同 Tab 时调用。
       与 hashchange 页面批次共用同一 _nextGeneration：旧 Tab 在途请求可自然完成
       （成功仍记 _pfDone），失败不重入新 Tab 队列、重试定时器被批次校验拦截。
       同 Tab 重复点击由视图侧守卫，不会调用本入口（避免批次被无意义清空）。 */
    nextPrefetchBatch: function () {
      this._nextGeneration();
    },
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

    /* 页面范围预取（YL-MOBILE-AUDIO-UX-FIX-03）：
       手势门控 + 串行 + 合并式登记——同一页面多个内容区多次调用时
       合并入队（去重、上限 _pfMaxPerPage），不互相覆盖、不因重复渲染累积。 */
    enqueuePrefetch: function (texts) {
      var list = (texts || []).slice(0, 24);
      if (!this.ready) {
        /* 清单未就绪：按文本合并暂存（去重 + 上限），onload 后冲刷 */
        for (var p = 0; p < list.length; p++) {
          var t0 = normalize(list[p]);
          if (t0 && this._pfPending.indexOf(t0) < 0 && this._pfPending.length < this._pfMaxPerPage) {
            this._pfPending.push(t0);
          }
        }
        return this._pfPending.length;
      }
      var added = 0;
      for (var i = 0; i < list.length; i++) {
        if (this._pfGenCount >= this._pfMaxPerPage) break; /* 当前页面预取总量上限 */
        var t = normalize(list[i]);
        if (!t) continue;
        var f = this.map[t];
        if (!f) continue;
        var key = 'audio/' + f;
        if (this._pfDone[key]) continue;       /* 已成功：不重复下载 */
        if (this._pfGenAdded[key]) continue;   /* 本页已登记（含在途）：去重，重复渲染不增长 */
        this._pfGenAdded[key] = true;
        this._pfGenCount++;
        this._pfQueue.push(key);
        added++;
      }
      if (added && this._pfAllowed && !this._pfPaused) this.drainPrefetch();
      return this._pfGenCount;
    },
    drainPrefetch: function () {
      if (!this._pfAllowed || this._pfPaused || this._pfBusy) return;
      var next = this._pfQueue.shift();
      if (!next) return;
      var self = this;
      var gen = this._pfGen; /* 批次标识：回调内校验，旧批次不得污染新页面 */
      this._pfBusy = true;
      fetch(next, { cache: 'reload' }).then(function (res) {
        /* 成功响应经 SW fetch 处理器回写运行时缓存（与点读同路径） */
        if (!res.ok) throw new Error('http ' + res.status);
        return res.blob();
      }).then(function () {
        /* 成功：无论哪一批次都记入成功缓存（避免重复下载），随后移交当前批次排水 */
        self._pfDone[next] = true;
        if (self._pfFail[next]) { delete self._pfFail[next]; }
        self._pfBusy = false;
        self.drainPrefetch();
      }).catch(function () {
        self._pfBusy = false;
        if (gen !== self._pfGen) {
          /* 旧批次失败：不得重入新页面队列，也不安排重试；移交当前批次排水 */
          self.drainPrefetch();
          return;
        }
        /* 同批次失败：有限重试（队列内补试至多 2 次，3 秒退避）；耗尽后不标完成，
           留待下次页面渲染（新批次）自然重试 */
        var n = (self._pfFail[next] || 0) + 1;
        self._pfFail[next] = n;
        if (self._pfQueue.indexOf(next) < 0 && n <= 2) self._pfQueue.push(next);
        if (self._pfQueue.length) {
          setTimeout(function () {
            if (gen === self._pfGen) self.drainPrefetch(); /* 旧批次重试定时器不跨页执行 */
          }, 3000);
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
  /* 页面批次（FIX-03）：hash 路由切换即递增批次——旧页队列/登记作废，
     旧批次在途请求回调内校验批次，不得污染新页面 */
  try {
    window.addEventListener('hashchange', function () { AudioPack._nextGeneration(); }, false);
  } catch (e) { /* 忽略 */ }
})(window);
