/* 语音点读（预生成音频包优先 + Web Speech API 降级）
   - 首选 audio/manifest.js 语音包（豆包同款音色预生成，见 js/audio-pack.js）
   - 包未命中 / 加载失败 / 被关闭时，回退浏览器语音合成（原逻辑保留）
   - 首次触摸时解锁（iOS Safari 需要在用户手势内触发一次播放/朗读）
   - 朗读失败或浏览器不支持时给出明确提示 */
(function (global) {
  'use strict';

  var synth = window.speechSynthesis;

  var PREFERRED_VOICES = [
    /* 高清神经语音优先（Edge/Win11 的 Online (Natural) 系列，远比传统 SAPI 语音清晰） */
    'Microsoft Aria Online (Natural)', 'Microsoft Jenny Online (Natural)',
    'Microsoft Ana Online (Natural)', 'Microsoft Guy Online (Natural)',
    'Microsoft Michelle Online (Natural)', 'Microsoft Ryan Online (Natural)',
    'Google US English',
    'Samantha', 'Microsoft Aria', 'Microsoft Jenny',
    'Microsoft Zira', 'Google UK English Female', 'Karen', 'Daniel', 'Microsoft Guy'
  ];

  function pickVoice(voices) {
    var en = voices.filter(function (v) { return /^en[-_]/i.test(v.lang) || v.lang === 'en'; });
    if (!en.length) return null;
    /* 命名里带 Natural 的在线神经语音优先（覆盖未来新增命名） */
    var natural = en.filter(function (v) { return /natural/i.test(v.name); });
    if (natural.length) {
      var usNat = natural.filter(function (v) { return /^en[-_]US/i.test(v.lang); })[0];
      return usNat || natural[0];
    }
    for (var i = 0; i < PREFERRED_VOICES.length; i++) {
      var name = PREFERRED_VOICES[i];
      for (var j = 0; j < en.length; j++) {
        if (en[j].name.indexOf(name) >= 0) return en[j];
      }
    }
    return en.filter(function (v) { return /^en[-_]US/i.test(v.lang); })[0] ||
           en.filter(function (v) { return /^en[-_]GB/i.test(v.lang); })[0] ||
           en[0];
  }

  /* iOS 音频解锁用：约 10ms 的 8kHz 静音 WAV（data URI，无需网络请求） */
  var SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

  var Speaker = {
    supported: !!(synth && typeof window.SpeechSynthesisUtterance !== 'undefined'),
    voice: null,
    _token: 0,
    _queueStopped: true,
    _queueRetry: null,
    /* 音频包播放状态 */
    _audioEl: null,
    _audioMode: false,

    init: function () {
      if (!this.supported) return;
      var self = this;
      var refresh = function () {
        var voices = synth.getVoices() || [];
        if (voices.length) self.voice = pickVoice(voices);
      };
      refresh();
      if (typeof synth.onvoiceschanged !== 'undefined') {
        synth.onvoiceschanged = refresh;
      }
      /* 部分浏览器语音列表异步加载，1 秒后再取一次 */
      setTimeout(refresh, 1000);
      this._installUnlock();
    },

    /* iOS / 部分 Android 浏览器要求第一次朗读发生在用户手势里 */
    _installUnlock: function () {
      var self = this;
      if (this._unlocked) return;
      var unlock = function () {
      if (self._unlocked) return;
      self._unlocked = true;
      try {
        /* 独立临时元素解锁：不占用主播放元素，避免与首次真实播放竞争
           （首次点击无声/回退的根因） */
        var ua = new Audio();
        ua.muted = true;
        ua.src = SILENT_WAV;
        var up = ua.play();
        if (up && up.then) {
          up.then(function () { ua.removeAttribute('src'); }).catch(function () { ua.removeAttribute('src'); });
        }
      } catch (e) { /* 忽略 */ }
      try {
        /* volume=0 的静音合成在部分 iOS 版本不解锁，用近无声的 0.01 */
        var u = new window.SpeechSynthesisUtterance(' ');
        u.volume = 0.01;
        u.rate = 1;
        u.onend = function () { self._unlockingAt = 0; };
        self._keep(u);
        self._unlockingAt = Date.now();
        synth.speak(u);
      } catch (e) { /* 忽略 */ }
        document.removeEventListener('pointerdown', unlock);
        document.removeEventListener('touchend', unlock);
        document.removeEventListener('click', unlock);
      };
      /* pointerdown 在同一次点击链里最早触发，保证后续点读 click 前已完成解锁 */
      document.addEventListener('pointerdown', unlock, false);
      document.addEventListener('touchend', unlock, false);
      document.addEventListener('click', unlock, false);
    },

    /* 持有 utterance 引用，防止回调触发前被垃圾回收（iOS 常见无声原因之一） */
    _keep: function (u) {
      if (!this._alive) this._alive = [];
      this._alive.push(u);
      if (this._alive.length > 24) this._alive.splice(0, 12);
    },

    _ensureAudio: function () {
      if (this._audioEl) return this._audioEl;
      var self = this; /* FIX-02：闭包捕获 this（此前引用到 window.self，playing/waiting 派发必抛错） */
      var a = new Audio();
      a.preload = 'auto';
      /* 实际发声/缓冲事件 → 状态事件（按钮动画与真实播放同步） */
      a.addEventListener('playing', function () { self._emitTts('tts:playing'); });
      a.addEventListener('waiting', function () { self._emitTts('tts:loading'); });
      /* 语速调节不变调（Safari 前缀属性兼容） */
      try {
        a.preservesPitch = true;
        if ('webkitPreservesPitch' in a) a.webkitPreservesPitch = true;
      } catch (e) { /* 忽略 */ }
      this._audioEl = a;
      return a;
    },

    _stopAudio: function () {
      if (!this._audioEl) return;
      try {
        this._audioEl.pause();
        /* 换源会自动归零，不再显式 currentTime=0（省一次 iOS 同步 seek，
           连续点击卡顿的根因之一） */
      } catch (e) { /* 忽略 */ }
      this._audioMode = false;
    },

    _applyRate: function (a, opts) {
      var r = (opts && opts.rate) || (global.Store && Store.data.settings.rate) || 0.9;
      /* 预生成录音本身语速合适，映射到温和区间，避免变速过度失真 */
      a.playbackRate = Math.min(1.35, Math.max(0.65, r));
    },

    /* 朗读一段文本。返回 'audio'/'speech' 表示所用通道，false 表示不可用 */
    speak: function (text, opts) {
      /* 独立朗读持有新令牌，会打断进行中的队列；先派发 end 让被打断的按钮状态复位 */
      this._emitTts('tts:end', text);
      return this._speakWithToken(++this._token, text, opts);
    },

    /* 播放通道透明化：每次实际发声派发 tts:channel 事件
     * （pack=豆包语音包 / device=设备语音 / device-fallback=语音包失败回退设备语音）。
     * 语法模块监听该事件向用户明示当前音色来源，确保设备语音回退不被误当作豆包音色。 */
    _emitChannel: function (channel, text, opts) {
      this.lastChannel = channel;
      try {
        document.dispatchEvent(new CustomEvent('tts:channel', {
          detail: { channel: channel, lang: (opts && opts.lang) || 'en', text: String(text || '').slice(0, 60) }
        }));
      } catch (e) { /* 极旧浏览器无 CustomEvent：忽略，不影响播放 */ }
    },

    /* 播放状态事件总线（喇叭按钮反馈/UI 状态驱动）：
       tts:start 新朗读开始（detail.btn=触发按钮，util.js 据此单点激活）；
       tts:loading 音频加载中；tts:playing 实际发声；tts:end 结束/停止/被打断 */
    _emitTts: function (type, text, btn) {
      try {
        document.dispatchEvent(new CustomEvent(type, { detail: { text: String(text || '').slice(0, 80), btn: btn || null } }));
      } catch (e) { /* 极旧浏览器忽略 */ }
    },

    /* 内部：以指定令牌朗读（队列复用同一令牌，保证链式回调不被自身作废） */
    _speakWithToken: function (token, text, opts) {
      opts = opts || {};
      if (!text) {
        if (opts.onend) opts.onend();
        return false;
      }
      var self = this;
      /* FIX-02 事件顺序：end（清上一按钮）→ start（单点激活本次按钮）→ loading → playing → end（复位）。
         speak() 入口已派发 end；此处 start 携带触发按钮，util.js 只激活这一个按钮 */
      this._emitTts('tts:start', text, opts.btn);

      /* 通道 1：预生成语音包（豆包同款音色，中英文均优先查找；未命中回退设备语音） */
      var url = global.AudioPack ? AudioPack.lookup(text) : null;
      if (url) {
        this._emitChannel('pack', text, opts);
        var done = false;
        var finishAudio = function (fallback) {
          if (done || token !== self._token) return;
          done = true;
          if (fallback) {
            /* 音频播放失败（404/解码/自动播放拦截）→ 回退设备语音（非静默：派发回退通道事件） */
            self._emitChannel('device-fallback', text, opts);
            self._speechWithToken(token, text, opts);
          } else if (opts.onend) {
            opts.onend();
          }
        };
        var a = this._ensureAudio();
        this._stopAudio();
        this._audioMode = true;
        /* FIX-02：end 派发加令牌守卫——旧音频自然播完与新 speak 竞态时，
           若令牌已换新则不再派发 end（否则会擦掉新按钮刚被 start 激活的状态） */
        a.onended = function () { if (token === self._token) self._emitTts('tts:end', text); finishAudio(false); };
        a.onerror = function () { finishAudio(true); };
        a.onabort = function () { /* stop() 主动中止：不算完成也不回退 */ };
        /* 同源快速重播：目标已加载时跳过换源重载（iOS 换源延迟 100-300ms 主因） */
        var sameSrc = false;
        try { sameSrc = (a.currentSrc || a.src || '').split('?')[0] === url.split('?')[0] && a.readyState > 0; } catch (e) { /* 忽略 */ }
        if (sameSrc) {
          try { a.currentTime = 0; } catch (e) { /* 忽略 */ }
        } else {
          a.src = url;
        }
        this._applyRate(a, opts);
        this._emitTts('tts:loading', text);
        try {
          var p = a.play();
          if (p && p.then) {
            p.catch(function (err) {
              /* pause/play 竞争（AbortError）：令牌仍有效则 250ms 后重试一次；
                 其他拒绝（如自动播放策略拦截）→ 回退设备语音 */
              var name = err && err.name || '';
              if (name.indexOf('Abort') === 0 && token === self._token) {
                setTimeout(function () {
                  if (done || token !== self._token) return;
                  var p2 = a.play();
                  if (p2 && p2.catch) p2.catch(function () { finishAudio(true); });
                }, 250);
                return;
              }
              finishAudio(true);
            });
          }
        } catch (e) {
          finishAudio(true);
        }
        return 'audio';
      }

      /* 通道 2：设备语音合成 */
      this._emitChannel('device', text, opts);
      return this._speechWithToken(token, text, opts);
    },

    _speechWithToken: function (token, text, opts) {
      opts = opts || {};
      var self = this;
      this._audioMode = false;
      if (!this.supported) {
        Util.toast('当前浏览器不支持语音朗读，建议使用 Safari 或 Chrome', 'warn');
        /* FIX-02：不可用路径也要派发 end，保证按钮状态最终复位 */
        self._emitTts('tts:end', text);
        if (opts.onend) opts.onend();
        return false;
      }
      /* iOS 长时间停留后合成器可能停在 paused 状态，先恢复 */
      try { if (synth.paused) synth.resume(); } catch (e) { /* 忽略 */ }
      /* 刚解锁 800ms 内不 cancel（会把 iOS 解锁音掐断、把合成器卡进静音状态），让朗读排队 */
      var justUnlocked = this._unlockingAt && (Date.now() - this._unlockingAt < 800);
      if (!justUnlocked) {
        try { synth.cancel(); } catch (e) { /* 忽略 */ }
      }
      var u = new window.SpeechSynthesisUtterance(text);
      var targetLang = opts.lang || 'en-US';
      var selectedVoice = null;
      if (opts.lang) {
        var availableVoices = synth.getVoices() || [];
        selectedVoice = availableVoices.filter(function (v) {
          return v.lang && v.lang.toLowerCase().indexOf(targetLang.toLowerCase()) === 0;
        })[0] || null;
      } else {
        selectedVoice = this.voice;
      }
      if (selectedVoice) {
        u.voice = selectedVoice;
        u.lang = selectedVoice.lang;
      } else {
        u.lang = targetLang;
      }
      u.rate = opts.rate || (global.Store && Store.data.settings.rate) || 0.9;
      u.pitch = opts.pitch != null ? opts.pitch : 1;

      var finished = false;
      /* FIX-02：设备语音通道接入状态事件链——
         finish 内派发 tts:end（令牌守卫在前：被打断/停止时早退不派发，
         避免"新 speak 的 end→start 已激活新按钮、旧句错误回调再清一次"的竞态）；
         u.onstart 派发 tts:playing，加载/发声状态与设备语音真实衔接 */
      var finish = function (err) {
        if (finished || token !== Speaker._token) return;
        finished = true;
        self._emitTts('tts:end', text);
        if (err) {
          Util.toast('朗读失败，请再点一次试试', 'warn');
          if (opts.onend) opts.onend();
        } else if (opts.onend) {
          opts.onend();
        }
      };
      u.onstart = function () { self._emitTts('tts:playing', text); };
      u.onend = function () { finish(false); };
      u.onerror = function (e) {
        /* 主动取消不算错误 */
        var t = e && e.error;
        finish(t !== 'interrupted' && t !== 'canceled');
      };
      /* 保底：长时间无任何回调（个别浏览器偶发）时放行 onend；
         若合成器仍在播/排队/暂停则顺延重查，绝不掐断正在播的长句 */
      var fallback = function () {
        if (finished || token !== Speaker._token) return;
        var busy = false;
        try { busy = synth.speaking || synth.pending || synth.paused; } catch (e) { /* 忽略 */ }
        if (busy) { setTimeout(fallback, 3000); return; }
        finish(false);
      };
      setTimeout(fallback, 12000);
      this._keep(u);
      try {
        synth.speak(u);
      } catch (e) {
        Util.toast('朗读失败：' + (e.message || e), 'warn');
        /* FIX-02：同步抛错路径同样派发 end 复位状态 */
        self._emitTts('tts:end', text);
        if (opts.onend) opts.onend();
        return false;
      }
      return 'speech';
    },

    stop: function () {
      this._token++;
      this._queueStopped = true;
      this._queueRetry = null;
      this._stopAudio();
      if (this.supported) {
        try { synth.cancel(); } catch (e) { /* 忽略 */ }
      }
      this._emitTts('tts:end');
    },

    /* 暂停/继续（音频包通道原生支持；语音合成通道部分浏览器支持有限，失败时返回 false） */
    pause: function () {
      if (this._audioMode && this._audioEl) {
        try { this._audioEl.pause(); return true; } catch (e) { return false; }
      }
      if (!this.supported) return false;
      try { synth.pause(); return true; } catch (e) { return false; }
    },

    resume: function () {
      if (this._audioMode && this._audioEl) {
        try {
          var p = this._audioEl.play();
          if (p && p.catch) p.catch(function () { /* 拒绝时交由上层重试 */ });
          return true;
        } catch (e) { return false; }
      }
      if (!this.supported) return false;
      try { synth.resume(); } catch (e) { return false; }
      /* 个别引擎（尤其 iOS Safari）resume 后仍卡在 paused：1.5 秒后仍无恢复迹象，
         则取消死态并从队列当前句重播，避免“既不暂停也不出声” */
      var self = this;
      setTimeout(function () {
        var stuck = false;
        try { stuck = synth.paused && !synth.speaking; } catch (e) { return; }
        if (!stuck) return;
        try { synth.cancel(); } catch (e) { /* 忽略 */ }
        var r = self._queueRetry;
        if (r && r.token === self._token) r.run();
      }, 1500);
      return true;
    },

    /* 连续播放：texts 数组逐个朗读，中间停顿 gap 毫秒
       opts: { gap, onItem(index), onDone(), pitchFn(index) }
       队列持有统一令牌：外部 speak()/stop() 会打断队列，队列自身不会自我作废
       返回 'audio'/'speech'（按第一句所用通道） */
    speakQueue: function (texts, opts) {
      opts = opts || {};
      var self = this;
      if (!this.supported && !(global.AudioPack && AudioPack.enabled())) {
        Util.toast('当前浏览器不支持语音朗读，建议使用 Safari 或 Chrome', 'warn');
        return false;
      }
      this.stop();
      var token = ++this._token;
      this._queueStopped = false;
      var i = 0;
      var firstChannel = null;

      var step = function () {
        if (self._queueStopped || token !== self._token) { self._queueRetry = null; return; }
        if (i >= texts.length) {
          self._queueStopped = true;
          self._queueRetry = null;
          if (opts.onDone) opts.onDone();
          return;
        }
        var idx = i;
        if (opts.onItem) opts.onItem(idx);
        var advanced = false;
        var advance = function () {
          if (advanced) return;
          advanced = true;
          setTimeout(function () {
            if (self._queueStopped || token !== self._token) return;
            i++;
            step();
          }, opts.gap != null ? opts.gap : 400);
        };
        var speakCurrent = function () {
          if (self._queueStopped || token !== self._token) return;
          /* 记录当前句，供 resume() 自愈时从本句重播（仅语音合成通道需要） */
          self._queueRetry = { token: token, run: speakCurrent };
          var ch = self._speakWithToken(token, texts[idx], {
            pitch: opts.pitchFn ? opts.pitchFn(idx) : undefined,
            lang: opts.lang,
            rate: opts.rate,
            onend: advance
          });
          if (firstChannel === null) firstChannel = ch;
        };
        speakCurrent();
        /* 句级看门狗：只兜底“引擎不回调”的死句——连续 4 秒确认空闲（不在播、
           不在排队、未暂停）才强制推进；仍在播的长句与暂停状态永不触发。
           音频包通道事件可靠，无需看门狗 */
        var idleTicks = 0;
        var watchdog = function () {
          if (advanced) return;
          if (self._queueStopped || token !== self._token) return;
          if (self._audioMode && self._audioEl) {
            var cur = self._audioEl;
            if (cur.paused || cur.ended) { advance(); return; }
            idleTicks = 0;
            setTimeout(watchdog, 1000);
            return;
          }
          var busy = false;
          try { busy = synth.speaking || synth.pending || synth.paused; } catch (e) { /* 忽略 */ }
          if (busy) idleTicks = 0; else idleTicks++;
          if (idleTicks >= 4) { advance(); return; }
          setTimeout(watchdog, 1000);
        };
        setTimeout(watchdog, 1000);
      };
      step();
      return firstChannel === null ? 'audio' : firstChannel;
    },

    /* 设备语音名称（语音包状态由设置页单独展示，见 AudioPack.describe） */
    voiceName: function () {
      if (!this.supported) return '不可用';
      var v = this.voice;
      if (!v) {
        try { v = pickVoice(synth.getVoices() || []); } catch (e) { /* 忽略 */ }
      }
      return v ? v.name : '未找到英语语音（将用系统默认语音朗读）';
    },

    /* 设备是否装有英语语音：无英语语音时点读/听力发音可能不标准，设置页据此提醒 */
    hasEnglishVoice: function () {
      if (!this.supported) return false;
      try { return !!pickVoice(synth.getVoices() || []); } catch (e) { return false; }
    }
  };

  global.Speaker = Speaker;
})(window);
