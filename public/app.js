(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('jv:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('jv:' + k, JSON.stringify(v)); } catch {} },
  };

  let videos = [];        // all, oldest first
  let view = [];          // currently displayed order (playback order)
  let birth = null;
  let newestFirst = store.get('newest', false);
  let idx = -1;
  let tab = 'all';

  const fmtTime = (s) => {
    if (!isFinite(s)) return '0:00';
    s = Math.max(0, Math.round(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(r).padStart(2, '0');
  };
  const fmtBig = (s) => {
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? `${h}h ${m}m` : `${m}m`;
  };
  const monthKey = (d) => { const x = new Date(d); return x.getFullYear() * 12 + x.getMonth(); };
  const monthName = (d) => new Date(d).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const dayLabel = (d) => new Date(d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const longDate = (d) => new Date(d).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const timeLabel = (d) => new Date(d).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const ageText = (d) => {
    if (!birth) return '';
    const a = new Date(birth), b = new Date(d);
    let m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() - (b.getDate() < a.getDate() ? 1 : 0);
    if (m < 0) return '';
    if (m < 24) return m === 0 ? 'Newborn' : `${m} month${m === 1 ? '' : 's'} old`;
    const y = Math.floor(m / 12), r = m % 12;
    return `${y} year${y === 1 ? '' : 's'}${r ? ` ${r} mo` : ''} old`;
  };

  // ---------- progress ----------
  const getPos = (id) => store.get('pos:' + id, null);
  const setPos = (id, t, d) => store.set('pos:' + id, { t, d });
  const progressOf = (v) => { const p = getPos(v.id); const d = v.duration || (p && p.d); return p && d ? p.t / d : 0; };

  // ---------- thumbnails (generated once in the browser, cached on the server) ----------
  const thumbQueue = [];
  let thumbBusy = 0;
  const thumbObs = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbObs.unobserve(e.target);
      const v = videos.find((x) => x.id === e.target.dataset.id);
      if (v && !v.hasThumb) { thumbQueue.push({ v, el: e.target }); pump(); }
    }
  }, { rootMargin: '300px' }) : null;

  function pump() {
    while (thumbBusy < 2 && thumbQueue.length) {
      const job = thumbQueue.shift();
      thumbBusy++;
      makeThumb(job.v).then((url) => {
        if (url) setThumb(job.el, url);
      }).finally(() => { thumbBusy--; pump(); });
    }
  }
  function setThumb(card, url) {
    const box = card.querySelector('.thumb');
    if (!box || box.querySelector('img')) return;
    for (const cls of ['fg', 'bg']) { // prepend order: bg ends up underneath fg
      const img = new Image();
      img.className = cls; img.alt = ''; img.src = url; img.decoding = 'async';
      box.prepend(img);
    }
  }
  function makeThumb(v) {
    return new Promise((resolve) => {
      const el = document.createElement('video');
      el.muted = true; el.preload = 'auto'; el.playsInline = true;
      let done = false;
      const finish = (ok) => {
        if (done) return; done = true;
        clearTimeout(timer);
        el.removeAttribute('src'); el.load();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(null), 20000);
      el.addEventListener('error', () => finish(null));
      el.addEventListener('loadedmetadata', () => {
        el.currentTime = Math.min(1.2, (el.duration || 2) * 0.15);
      });
      el.addEventListener('seeked', () => {
        try {
          const c = document.createElement('canvas');
          const w = 480, h = Math.round(w * (el.videoHeight / el.videoWidth)) || 270;
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(el, 0, 0, w, h);
          c.toBlob((blob) => {
            if (!blob) return finish(null);
            fetch('/thumb/' + v.id, { method: 'POST', body: blob }).catch(() => {});
            v.hasThumb = true;
            finish(URL.createObjectURL(blob));
          }, 'image/jpeg', 0.78);
        } catch { finish(null); }
      }, { once: true });
      el.src = '/video/' + v.id;
    });
  }

  // ---------- library rendering ----------
  const heartSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z"/></svg>';
  async function setFav(v, on) {
    const r = await fetch('/api/fav/' + v.id, { method: 'POST', body: JSON.stringify({ on }) }).catch(() => null);
    if (!r || !r.ok) return alert('Could not save the favourite. Is the server running?');
    v.fav = on;
    document.querySelectorAll(`.cell[data-id="${v.id}"] .heart`).forEach((h) => h.setAttribute('aria-pressed', String(on)));
    if (view[idx] === v) $('#favBtn').setAttribute('aria-pressed', String(on));
    if (tab === 'favourites' && player.hidden) render();
  }
  function card(v) {
    const cell = document.createElement('div');
    cell.className = 'cell'; cell.dataset.id = v.id;
    const heart = document.createElement('button');
    heart.type = 'button'; heart.className = 'heart'; heart.innerHTML = heartSvg;
    heart.setAttribute('aria-pressed', String(v.fav));
    heart.setAttribute('aria-label', 'Favourite video from ' + longDate(v.date));
    heart.addEventListener('click', () => setFav(v, !v.fav));
    const b = document.createElement('button');
    b.className = 'card'; b.type = 'button'; b.dataset.id = v.id;
    const pr = progressOf(v);
    if (pr > 0.92) b.classList.add('seen');
    b.setAttribute('aria-label', `Play video from ${longDate(v.date)} at ${timeLabel(v.date)}${v.duration ? ', ' + fmtTime(v.duration) : ''}`);
    b.innerHTML =
      `<div class="thumb">` +
      (v.hasThumb ? `<img class="bg" src="/thumb/${v.id}" alt="" loading="lazy" decoding="async"><img class="fg" src="/thumb/${v.id}" alt="" loading="lazy" decoding="async">` : '') +
      `<div class="play"><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v16l14-8z"/></svg></span></div>` +
      (v.duration ? `<span class="dur">${fmtTime(v.duration)}</span>` : '') +
      (pr > 0.02 && pr <= 0.92 ? `<div class="prog"><i style="width:${(pr * 100).toFixed(0)}%"></i></div>` : '') +
      `</div><div class="meta"><b>${dayLabel(v.date)}</b><span>${v.dated ? timeLabel(v.date) : 'date unsure'}</span></div>`;
    b.addEventListener('click', () => open(v.id));
    if (!v.hasThumb && thumbObs) thumbObs.observe(b);
    cell.append(b, heart);
    return cell;
  }

  function render() {
    const shown = videos.filter((v) => tab === 'highlights' ? v.highlight : tab === 'favourites' ? v.fav : tab !== 'reels' && tab !== 'photos');
    view = newestFirst ? shown.reverse() : shown;
    const groups = $('#groups');
    groups.textContent = '';
    let cur = null, grid = null;
    for (const v of view) {
      const k = monthKey(v.date);
      if (k !== cur) {
        cur = k;
        const sec = document.createElement('section');
        sec.className = 'month';
        const d = new Date(v.date);
        sec.id = `m-${d.getFullYear()}-${d.getMonth() + 1}`;
        sec.dataset.year = d.getFullYear();
        sec.innerHTML = `<div class="month-head"><h2>${monthName(v.date)}</h2><span class="count"></span><span class="age">${ageText(v.date)}</span></div><div class="grid"></div>`;
        groups.append(sec);
        grid = sec.querySelector('.grid');
      }
      grid.append(card(v));
    }
    groups.querySelectorAll('.month').forEach((s) => {
      const n = s.querySelectorAll('.card').length;
      s.querySelector('.count').textContent = `${n} video${n === 1 ? '' : 's'}`;
    });
    $('#empty').hidden = view.length > 0 || tab === 'reels' || tab === 'photos';
    $('#empty').textContent = tab === 'favourites' ? 'No favourites yet. Tap the heart on any video.'
      : tab === 'highlights' ? 'No highlights yet. Run "python analyze.py", then restart the server.'
      : 'No videos found. Check videoDir in config.json.';
    $('#reels').hidden = tab !== 'reels';
    $('#tools').hidden = tab === 'reels' || tab === 'photos';
    $('#home').hidden = tab !== 'all';
    $('#photos').hidden = tab !== 'photos';
    $('#sortLabel').textContent = newestFirst ? 'Newest first' : 'Oldest first';
    renderContinue();
  }

  function renderContinue() {
    const box = $('#continue');
    if (tab !== 'all') { box.hidden = true; return; }
    const items = videos.filter((v) => { const p = progressOf(v); return p > 0.02 && p <= 0.92; })
      .sort((a, b) => (getPos(b.id).at || 0) - (getPos(a.id).at || 0)).slice(0, 8);
    box.hidden = !items.length;
    box.textContent = '';
    if (!items.length) return;
    box.innerHTML = '<h2>Continue watching</h2><div class="row-scroll"></div>';
    const row = box.querySelector('.row-scroll');
    items.forEach((v) => row.append(card(v)));
  }

  function renderYears() {
    const years = [...new Set(videos.map((v) => new Date(v.date).getFullYear()))].sort();
    const box = $('#years');
    box.textContent = '';
    years.forEach((y) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = y;
      b.addEventListener('click', () => {
        const t = document.querySelector(`.month[data-year="${y}"]`) || null;
        const all = [...document.querySelectorAll(`.month[data-year="${y}"]`)];
        (newestFirst ? all[0] : all[0] || t)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      });
      box.append(b);
    });
    // highlight the year currently in view
    const yObs = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) {
        const y = e.target.dataset.year;
        box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.textContent === y)));
      }
    }, { rootMargin: '-160px 0px -70% 0px' });
    document.querySelectorAll('.month').forEach((m) => yObs.observe(m));
  }

  // ---------- player ----------
  const player = $('#player'), video = $('#video');
  const seek = $('#seek'), toast = $('#pToast');
  let skip = store.get('skip', 10);
  let auto = store.get('auto', true);
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
  let speed = 1;
  let idleTimer, toastTimer, lastSave = 0, scrub = false;

  function open(id, { fromHash = false } = {}) {
    const i = view.findIndex((v) => v.id === id);
    if (i < 0) return;
    const wasOpen = !player.hidden;
    idx = i;
    const v = view[i];
    player.hidden = false;
    document.body.style.overflow = 'hidden';
    $('#pError').hidden = true;
    $('#favBtn').setAttribute('aria-pressed', String(v.fav));
    player.classList.remove('err');
    $('#pDate').textContent = longDate(v.date);
    $('#pMeta').textContent = [timeLabel(v.date), ageText(v.date), `${i + 1} of ${view.length}`].filter(Boolean).join(' · ');
    player.style.setProperty('--bd', v.hasThumb ? `url(/thumb/${v.id})` : 'none');
    video.src = '/video/' + v.id;
    video.playbackRate = speed;
    const p = getPos(v.id);
    const resume = p && p.d && p.t > 3 && p.t < p.d - 5 ? p.t : 0;
    video.addEventListener('loadedmetadata', () => { if (resume) video.currentTime = resume; }, { once: true });
    video.play().catch(() => {});
    if (!fromHash) history[wasOpen ? 'replaceState' : 'pushState']({ v: id }, '', '#v=' + id);
    wake();
    $('#playBtn').focus({ preventScroll: true });
  }

  function close(fromPop = false) {
    if (player.hidden) return;
    save(true);
    video.pause(); video.removeAttribute('src'); video.load();
    player.hidden = true;
    document.body.style.overflow = '';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (!fromPop && location.hash) history.back();
    const last = view[idx];
    if (tab === 'favourites') render(); else { refreshCard(last); renderContinue(); }
    document.querySelector(`.card[data-id="${view[idx]?.id}"]`)?.focus({ preventScroll: false });
  }
  function refreshCard(v) {
    if (!v) return;
    document.querySelectorAll(`.cell[data-id="${v.id}"]`).forEach((old) => { const n = card(v); old.replaceWith(n); });
  }

  const go = (d) => { const n = idx + d; if (n >= 0 && n < view.length) { save(true); refreshCard(view[idx]); open(view[n].id); } else flash(d > 0 ? 'Last video' : 'First video'); };
  const jump = (s) => {
    const d = video.duration || Infinity;
    video.currentTime = Math.min(Math.max(0, video.currentTime + s), isFinite(d) ? d : video.currentTime + s);
    flash((s > 0 ? '+' : '−') + Math.abs(s) + 's', s > 0 ? 'right' : 'left');
  };
  function flash(text, side = '') {
    toast.textContent = text;
    toast.className = 'p-toast show ' + side;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast.className = 'p-toast ' + side), 650);
  }
  const toggle = () => (video.paused ? video.play() : video.pause());

  function save(force) {
    const v = view[idx];
    if (!v || !isFinite(video.duration) || !video.duration) return;
    const now = Date.now();
    if (!force && now - lastSave < 3000) return;
    lastSave = now;
    const t = video.ended ? 0 : video.currentTime;
    store.set('pos:' + v.id, { t, d: video.duration, at: now });
    if (video.ended || t > video.duration - 3) store.set('pos:' + v.id, { t: video.duration, d: video.duration, at: now });
  }

  function wake() {
    player.classList.remove('idle');
    clearTimeout(idleTimer);
    if (!video.paused) idleTimer = setTimeout(() => {
      if (!player.contains(document.activeElement) || document.activeElement === document.body || document.activeElement.id === 'playBtn') player.classList.add('idle');
    }, 2800);
  }

  video.addEventListener('timeupdate', () => {
    const d = video.duration || 0;
    $('#tCur').textContent = fmtTime(video.currentTime);
    if (d && !scrub) { seek.value = (video.currentTime / d) * 1000; paintSeek(); }
    save(false);
  });
  const paintSeek = () => seek.style.setProperty('--p', (seek.value / 10) + '%');
  let fill = store.get('fill', false);
  function applyFit() {
    const portrait = video.videoHeight > video.videoWidth;
    player.classList.toggle('portrait', portrait);
    player.classList.toggle('fill', fill);
    const b = $('#fitBtn');
    b.textContent = fill ? 'Fill' : 'Fit';
    b.setAttribute('aria-pressed', String(fill));
    b.setAttribute('aria-label', fill ? 'Showing zoomed to fill; switch to fit whole video' : 'Showing whole video; switch to fill screen');
  }
  video.addEventListener('loadedmetadata', applyFit);
  $('#fitBtn').addEventListener('click', () => { fill = !fill; store.set('fill', fill); applyFit(); });
  video.addEventListener('durationchange', () => { $('#tDur').textContent = fmtTime(video.duration); });
  video.addEventListener('progress', () => {
    const d = video.duration; if (!d || !video.buffered.length) return;
    $('#bufBar').style.width = (video.buffered.end(video.buffered.length - 1) / d) * 100 + '%';
  });
  const syncPlay = () => {
    const paused = video.paused;
    $('#icPlay').toggleAttribute('hidden', !paused); $('#icPause').toggleAttribute('hidden', paused); // SVG has no .hidden property
    $('#playBtn').setAttribute('aria-label', paused ? 'Play (Space)' : 'Pause (Space)');
    player.classList.toggle('paused', paused);
    wake();
  };
  video.addEventListener('play', syncPlay);
  video.addEventListener('pause', () => { syncPlay(); save(true); });
  video.addEventListener('ended', () => {
    save(true);
    if (auto && idx < view.length - 1) go(1);
  });
  video.addEventListener('error', () => {
    if (!video.getAttribute('src')) return;
    player.classList.add('err');
    $('#pError').hidden = false;
  });
  seek.addEventListener('input', () => {
    scrub = true; paintSeek();
    const t = (seek.value / 1000) * (video.duration || 0);
    $('#tCur').textContent = fmtTime(t);
    if (video.duration) video.currentTime = t;
  });
  seek.addEventListener('change', () => { scrub = false; });

  $('#playBtn').addEventListener('click', toggle);
  $('#bigPlay').addEventListener('click', toggle);
  $('#backBtn').addEventListener('click', () => jump(-skip));
  $('#fwdBtn').addEventListener('click', () => jump(skip));
  $('#prevBtn').addEventListener('click', () => go(-1));
  $('#nextBtn').addEventListener('click', () => go(1));
  $('#nextErrBtn').addEventListener('click', () => go(1));
  $('#closeBtn').addEventListener('click', () => close());
  $('#fsBtn').addEventListener('click', toggleFs);
  function toggleFs() {
    if (document.fullscreenElement) document.exitFullscreen();
    else player.requestFullscreen?.().catch(() => {});
  }

  // single click on picture = play/pause; double click = fullscreen; double-tap sides = skip
  let clickTimer = null;
  video.addEventListener('click', (e) => {
    const r = video.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (clickTimer) {
      clearTimeout(clickTimer); clickTimer = null;
      if (e.pointerType === 'touch' || matchMedia('(pointer: coarse)').matches) jump(x < 0.4 ? -skip : x > 0.6 ? skip : 0);
      else toggleFs();
      return;
    }
    clickTimer = setTimeout(() => { clickTimer = null; toggle(); }, 260);
  });

  // skip amount
  function setSkip(n) {
    skip = n; store.set('skip', n);
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.skip) === n)));
    document.querySelectorAll('.skip-n').forEach((el) => (el.textContent = n === 60 ? '60' : n));
    $('#backBtn').setAttribute('aria-label', `Back ${n} seconds (J)`);
    $('#fwdBtn').setAttribute('aria-label', `Forward ${n} seconds (L)`);
  }
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setSkip(Number(b.dataset.skip))));
  setSkip(skip);

  function setAuto(on) { auto = on; store.set('auto', on); $('#autoBtn').setAttribute('aria-pressed', String(on)); }
  $('#autoBtn').addEventListener('click', () => setAuto(!auto));
  setAuto(auto);

  const cycleSpeed = () => { speed = speeds[(speeds.indexOf(speed) + 1) % speeds.length]; video.playbackRate = speed; $('#speedBtn').textContent = speed + '×'; flash(speed + '×'); };
  $('#speedBtn').addEventListener('click', cycleSpeed);

  const vol = $('#vol');
  vol.value = store.get('vol', 1); video.volume = Number(vol.value);
  vol.addEventListener('input', () => { video.volume = Number(vol.value); video.muted = false; store.set('vol', Number(vol.value)); });
  $('#muteBtn').addEventListener('click', () => { video.muted = !video.muted; flash(video.muted ? 'Muted' : 'Sound on'); });

  ['mousemove', 'touchstart', 'keydown', 'pointerdown'].forEach((ev) => player.addEventListener(ev, wake, { passive: true }));

  document.addEventListener('keydown', (e) => {
    if (player.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const onRange = e.target === seek || e.target === vol;
    const focusedBtn = e.target.tagName === 'BUTTON';
    if ((k === ' ' || k === 'enter') && focusedBtn) return; // let the focused button act
    const handled = {
      ' ': toggle, k: toggle,
      j: () => jump(-skip), l: () => jump(skip),
      arrowleft: () => !onRange && jump(-5), arrowright: () => !onRange && jump(5),
      arrowup: () => { if (!onRange) { video.volume = Math.min(1, video.volume + .1); vol.value = video.volume; flash(Math.round(video.volume * 100) + '%'); } },
      arrowdown: () => { if (!onRange) { video.volume = Math.max(0, video.volume - .1); vol.value = video.volume; flash(Math.round(video.volume * 100) + '%'); } },
      n: () => go(1), p: () => go(-1), h: () => $('#favBtn').click(), f: toggleFs, m: () => $('#muteBtn').click(), s: cycleSpeed,
      escape: () => { if (!document.fullscreenElement) close(); },
      home: () => (video.currentTime = 0), end: () => (video.currentTime = video.duration),
    }[k] || (/^[0-9]$/.test(k) ? () => (video.currentTime = (video.duration || 0) * Number(k) / 10) : null);
    if (handled) { e.preventDefault(); handled(); wake(); }
  });

  // trap focus inside dialog
  player.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...player.querySelectorAll('button, input')].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  window.addEventListener('popstate', () => {
    const m = location.hash.match(/v=([0-9a-f]{12})/);
    if (m) open(m[1], { fromHash: true }); else close(true);
  });
  window.addEventListener('pagehide', () => save(true));

  // ---------- header controls ----------
  $('#sortBtn').addEventListener('click', () => { newestFirst = !newestFirst; store.set('newest', newestFirst); render(); renderYears(); });
  $('#randomBtn').addEventListener('click', () => { const v = view[Math.floor(Math.random() * view.length)]; if (v) open(v.id); });

  $('#favBtn').addEventListener('click', () => view[idx] && setFav(view[idx], !view[idx].fav));

  // ---------- tabs ----------
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    tab = b.dataset.tab;
    $('#tabs').querySelectorAll('button').forEach((x) => x === b ? x.setAttribute('aria-current', 'page') : x.removeAttribute('aria-current'));
    render(); renderYears();
    window.scrollTo(0, 0);
    if (tab === 'reels') pollReel();
    if (tab === 'photos') loadPhotos();
  });

  // ---------- photos ----------
  let allPhotos = [], shownPhotos = [], photoFilter = 'all', at = 0;
  const lightbox = $('#lightbox');
  async function loadPhotos() {
    const data = await fetch('/api/photos').then((r) => r.json()).catch(() => null);
    if (!data) { $('#photoEmpty').hidden = false; $('#photoEmpty').textContent = 'Could not reach the server.'; return; }
    allPhotos = data.photos;
    renderPhotos();
  }
  function renderPhotos() {
    shownPhotos = allPhotos.filter((p) => photoFilter === 'all' || p[photoFilter]).sort((a, b) => b.dated - a.dated); // undated in one group, last
    const sections = [];
    let month = null, grid;
    shownPhotos.forEach((p, i) => {
      const m = p.dated ? monthName(p.date) : 'Date unsure';
      if (m !== month) {
        month = m;
        const s = document.createElement('section');
        s.className = 'month';
        s.innerHTML = `<div class="month-head"><h2>${m}</h2><span class="age">${p.dated ? ageText(p.date) : ''}</span></div><div class="photo-grid"></div>`;
        sections.push(s);
        grid = s.querySelector('.photo-grid');
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = `<img src="/photo-thumb/${p.id}" alt="Photo, ${longDate(p.date)}" loading="lazy">`;
      b.addEventListener('click', () => { showPhoto(i); lightbox.showModal(); });
      grid.append(b);
    });
    $('#photoGroups').replaceChildren(...sections);
    $('#photoEmpty').hidden = shownPhotos.length > 0;
  }
  function showPhoto(i) {
    at = (i + shownPhotos.length) % shownPhotos.length;
    const p = shownPhotos[at];
    $('#lbImg').src = '/photo/' + p.id;
    $('#lbImg').alt = 'Photo, ' + longDate(p.date);
    $('#lbDate').textContent = p.dated ? [longDate(p.date), ageText(p.date)].filter(Boolean).join(' · ') : 'Date unsure';
    $('#lbFav').setAttribute('aria-pressed', String(p.fav));
  }
  const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body || {}) })
    .then((r) => r.ok).catch(() => false).then((ok) => { if (!ok) alert('Could not save. Is the server running?'); return ok; });
  $('#photoFilter').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    photoFilter = b.dataset.f;
    $('#photoFilter').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderPhotos();
  });
  $('#lbPrev').addEventListener('click', () => showPhoto(at - 1));
  $('#lbNext').addEventListener('click', () => showPhoto(at + 1));
  $('#lbClose').addEventListener('click', () => lightbox.close());
  lightbox.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') showPhoto(at - 1);
    if (e.key === 'ArrowRight') showPhoto(at + 1);
  });
  lightbox.addEventListener('close', () => { if (photoFilter === 'fav') renderPhotos(); });
  $('#lbFav').addEventListener('click', async () => {
    const p = shownPhotos[at];
    if (await post('/api/photo-fav/' + p.id, { on: !p.fav })) { p.fav = !p.fav; showPhoto(at); }
  });
  $('#lbNot').addEventListener('click', async () => {
    const p = shownPhotos[at];
    if (!await post('/api/photo-reject/' + p.id)) return;
    allPhotos = allPhotos.filter((x) => x !== p);
    const y = window.scrollY;
    renderPhotos();
    window.scrollTo(0, y);
    if (shownPhotos.length) showPhoto(at); else lightbox.close();
  });

  // ---------- swipe left / right for next / previous ----------
  function onSwipe(el, move) {
    let from = null;
    el.addEventListener('touchstart', (e) => {
      const ignore = e.touches.length > 1 || e.target.closest('.p-bar, .p-top, .lb-bar, .p-error') || (window.visualViewport?.scale || 1) > 1.05;
      from = ignore ? null : e.touches[0];
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (!from) return;
      const dx = e.changedTouches[0].clientX - from.clientX, dy = e.changedTouches[0].clientY - from.clientY;
      from = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
    });
  }
  onSwipe(player, go);
  onSwipe(lightbox, (d) => showPhoto(at + d));

  // ---------- reels ----------
  let pollTimer, reelNames = '';
  async function pollReel() {
    clearTimeout(pollTimer);
    const s = await fetch('/api/reel').then((r) => r.json()).catch(() => null);
    if (!s) { $('#reelStatus').textContent = 'Could not reach the server.'; return; }
    const sel = $('#musicSelect');
    const opts = ['', ...s.music];
    if (sel.options.length !== opts.length) {
      sel.replaceChildren(...opts.map((f) => new Option(f ? f.replace(/\.\w+$/, '') : 'No music', f)));
      sel.value = s.music[0] || '';
    }
    $('#makeBtn').disabled = s.running;
    $('#reelProgress').hidden = !s.running;
    $('#reelProgress').value = s.progress;
    $('#reelStatus').textContent = s.running ? `Making your reel… ${s.progress}%`
      : s.error ? 'The reel failed: ' + s.error.slice(-200) : '';
    if (reelNames !== s.reels.join()) {
      reelNames = s.reels.join();
      $('#reelList').replaceChildren(...s.reels.map((name) => {
        const fig = document.createElement('figure');
        fig.innerHTML = `<video controls preload="metadata" src="/reel/${name}"></video><figcaption>${name} · <a href="/reel/${name}" download>Download</a></figcaption>`;
        return fig;
      }));
    }
    if (s.running) pollTimer = setTimeout(pollReel, 2000);
  }
  $('#reelForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = JSON.stringify(Object.fromEntries(new FormData(e.target)));
    const r = await fetch('/api/reel', { method: 'POST', body }).catch(() => null);
    const data = r && await r.json();
    if (!r || !r.ok) { $('#reelStatus').textContent = data?.error || 'Could not reach the server.'; return; }
    pollReel();
  });

  // ---------- home ----------
  const goTab = (name) => $(`#tabs [data-tab="${name}"]`).click();
  $('#newReel').addEventListener('click', () => goTab('reels'));
  $('#quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-reel]');
    if (!b) return;
    $('#reelForm').source.value = b.dataset.reel;
    $('#reelForm').minutes.value = b.dataset.min;
    goTab('reels');
    $('#makeBtn').focus();
  });
  async function renderHome(total) {
    const h = new Date().getHours();
    $('#greeting').textContent = `Good ${h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}${document.body.dataset.parent ? ', ' + document.body.dataset.parent : ''}`;
    $('#heroSub').textContent = birth ? `${document.body.dataset.child} is ${ageText(Date.now()).replace(' old', '').replace(' mo', ' months')} old` : '';
    const hero = videos.filter((v) => v.highlight && v.hasThumb);
    if (hero.length) $('#hero').style.setProperty('--hero', `url(/thumb/${hero[Math.floor(Math.random() * hero.length)].id})`);
    const photos = await fetch('/api/photos').then((r) => r.json()).then((d) => d.photos.length).catch(() => 0);
    $('#stats').innerHTML = [['Videos', videos.length], ['Of footage', fmtBig(total)], ['Photos', photos], ['Highlights', videos.filter((v) => v.highlight).length]]
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    $('#sideCount').textContent = videos.length;
  }

  // ---------- boot ----------
  fetch('/api/videos').then((r) => r.json()).then((data) => {
    videos = data.videos; birth = data.birthDate;
    const total = videos.reduce((s, v) => s + (v.duration || 0), 0);
    const first = videos[0], last = videos[videos.length - 1];
    $('#summary').textContent = videos.length
      ? `${new Date(first.date).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })} – ${new Date(last.date).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`
      : 'No videos found';
    render(); renderYears(); renderHome(total);
    const m = location.hash.match(/v=([0-9a-f]{12})/);
    if (m) open(m[1], { fromHash: true });
  }).catch(() => { $('#summary').textContent = 'Could not reach the server — is it running?'; });
})();
