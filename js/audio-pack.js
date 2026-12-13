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
    /* 预取队列（YL-MOBILE-AUDIO-UX-FIX-01）：手势门控+串行+去重 */
    _pfQueue: [],
    _pfDone: {},
    _pfPending: [],
    _pfAllowed: false,
    _pfBusy: false,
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
          /* 清单就绪后冲刷视图登记的预取队列 */
          if (self._pending && self._pending.length) {
            var pp = self._pending; self._pending = [];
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

    /* 手势门控预取（YL-MOBILE-AUDIO-UX-FIX-01）：
       首次用户交互后，把视图登记的音频提前拉取（有界串行），
       使首次点读时音频已在 HTTP/SW 运行时缓存中，把网络延迟移出关键路径。
       不预取全部 1273 条——仅视图登记的前 N 条。 */
    enqueuePrefetch: function (texts) {
      if (!this.ready) {
        /* 清单未就绪：暂存，onload 后冲刷 */
        this._pending = (this._pending || []).concat(texts || []);
        return this._pending.length;
      }
      var added = 0;
      for (var i = 0; i < (texts || []).length && added < 12; i++) {
        var t = normalize(texts[i]);
        if (!t) continue;
        var f = this.map[t];
        if (!f || this._pfDone[f]) continue;
        this._pfDone[f] = true;
        this._pfQueue.push('audio/' + f);
        added++;
      }
      if (this._pfAllowed) this.drainPrefetch();
      return this._pfQueue.length;
    },
    drainPrefetch: function () {
      if (!this._pfAllowed || this._pfBusy) return;
      var self = this;
      var next = this._pfQueue.shift();
      if (!next) return;
      this._pfBusy = true;
      fetch(next, { cache: 'reload' }).then(function (res) {
        /* 成功响应经 SW fetch 处理器回写运行时缓存（与点读同路径） */
        return res.ok ? res.blob() : null;
      }).catch(function () { return null; }).then(function () {
        self._pfBusy = false;
        self.drainPrefetch();
      });
    },
    armPrefetch: function () {
      this._pfAllowed = true;
      this.drainPrefetch();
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
})(window);
