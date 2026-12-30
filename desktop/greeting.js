// Bannière d'accueil au-dessus des onglets.
// - Journée en cours : « Bonjour <nom> » + rappel de saisir ses tâches
// - À partir de 17h, journée incomplète : emoji fâché + rappel insistant
// - Journée complète : emoji qui saute, feu d'artifice et citation de motivation
// Chargé après week.js : réutilise user, serverUrl, weekEntries, workedHours, isAbsenceTask…

const GREETING_LATE_HOUR = 17;
const GREETING_TICK_MS = 60 * 1000;

const GREETING_EMOJI = {
  day:  { src: 'assets/emoji/1f60a.webp', alt: '😊' },
  late: { src: 'assets/emoji/1f620.webp', alt: '😠' },
  done: { src: 'assets/emoji/1f973.webp', alt: '🥳' },
  extra: { src: 'assets/emoji/1f929.webp', alt: '🤩' },
  rest: { src: 'assets/emoji/1f634.webp', alt: '😴' }
};

const GREETING_QUOTES = [
  ['Ce n\'est pas parce que les choses sont difficiles que nous n\'osons pas, c\'est parce que nous n\'osons pas qu\'elles sont difficiles.', 'Sénèque'],
  ['Le génie est fait d\'un pour cent d\'inspiration et de quatre-vingt-dix-neuf pour cent de transpiration.', 'Thomas Edison'],
  ['La qualité n\'est jamais un accident ; c\'est toujours le résultat d\'un effort intelligent.', 'John Ruskin'],
  ['Le talent gagne des matchs, mais le travail d\'équipe gagne des championnats.', 'Michael Jordan'],
  ['Le travail éloigne de nous trois grands maux : l\'ennui, le vice et le besoin.', 'Voltaire'],
  ['Vingt fois sur le métier remettez votre ouvrage.', 'Nicolas Boileau'],
  ['À vaincre sans péril, on triomphe sans gloire.', 'Pierre Corneille'],
  ['Rien ne sert de courir ; il faut partir à point.', 'Jean de La Fontaine'],
  ['Petit à petit, l\'oiseau fait son nid.', 'Proverbe'],
  ['Une journée bien remplie, c\'est une brique de plus dans quelque chose de grand.', ''],
  ['Vous n\'avez pas seulement travaillé aujourd\'hui : vous avez avancé.', ''],
  ['Les grandes réussites sont faites de petites journées comme celle-ci.', ''],
  ['Mission accomplie. Demain, on remet ça — en mieux.', '']
];

const GREETING_DAY_LINES = [
  'N\'oubliez pas de saisir vos tâches d\'aujourd\'hui.',
  'Pensez à saisir vos tâches d\'aujourd\'hui au fil de la journée.',
  'Une petite minute pour saisir vos tâches d\'aujourd\'hui ?'
];

let greetingEntries = null;   // activités de la semaine en cours (pour aujourd'hui)
let greetingDay = null;       // jour auquel greetingEntries a été chargé
let greetingSignature = '';   // contenu affiché : on ne reconstruit la bannière que s'il change
let greetingOwner = null;
let greetingMood = null;
let greetingRequest = 0;
let greetingShow = null;      // feu d'artifice de la bannière

const greetingReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Choix stable pour la journée (évite que le texte change à chaque rafraîchissement)
function greetingPick(list, salt = '') {
  const key = `${todayISO()}|${user?.nom || ''}|${salt}`;
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

// Appelé par refreshWeek avec la liste de la semaine affichée
function updateGreeting(list, monday) {
  if (user?.nom !== greetingOwner) {
    greetingOwner = user?.nom || null;
    greetingEntries = null;
    greetingMood = null;
    greetingSignature = '';
  }
  if (monday === weekBounds().monday) {
    greetingEntries = list;
    greetingDay = todayISO();
    renderGreeting();
  } else {
    fetchGreetingEntries();
  }
}

// La semaine affichée n'est pas la semaine en cours : on charge celle-ci à part
async function fetchGreetingEntries() {
  if (!user || !serverUrl) return;
  const request = ++greetingRequest;
  const owner = user.nom;
  const who = encodeURIComponent(owner);
  const { monday, sunday } = weekBounds();
  try {
    const res = await fetch(`${serverUrl}/api/entries?caller=${who}&nom=${who}&du=${monday}&au=${sunday}`);
    if (!res.ok) return;
    const list = await res.json();
    if (request !== greetingRequest || user?.nom !== owner) return;
    greetingEntries = list;
    greetingDay = todayISO();
    renderGreeting();
  } catch (err) {
    console.warn('[greeting]', err);
  }
}

function greetingToday() {
  const today = todayISO();
  const list = (greetingEntries || []).filter(e => isAbsenceTask(e.tache)
    ? e.date <= today && absenceEndDate(e) >= today
    : e.date === today);
  return {
    done: workedHours(list),
    goal: expectedHoursPerPerson(today, today),
    absent: list.some(e => isAbsenceTask(e.tache))
  };
}

function renderGreeting() {
  const box = $id('greeting');
  if (!box) return;
  if (!user || user.is_super_admin || !greetingEntries) {
    box.classList.add('hidden');
    stopGreetingShow();
    greetingSignature = '';
    return;
  }

  const { done, goal, absent } = greetingToday();
  const now = new Date();
  const firstName = String(user.nom).trim().split(/\s+/)[0];
  const name = `<span class="gr-name">${escapeHtml(firstName)}</span>`;
  const left = Math.max(0, goal - done);
  let mood;
  if ((!goal && !done) || (absent && done < goal)) mood = 'rest';
  else if (done > goal) mood = 'extra';   // au-delà de l'objectif du jour
  else if (done >= goal) mood = 'done';
  else if (now.getHours() >= GREETING_LATE_HOUR) mood = 'late';
  else mood = 'day';
  const party = mood === 'done' || mood === 'extra';

  const kicker = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const cta = label => `<button type="button" class="gr-cta" data-gr="new">
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>${label}</button>`;
  let title;
  let body;
  if (mood === 'day') {
    title = `${now.getHours() < 12 ? 'Bonjour' : 'Bon après-midi'} ${name} !`;
    body = done
      ? `<p class="gr-sub">Beau début ! Encore <b>${hoursText(left)}</b> à saisir pour compléter votre journée.</p>`
      : `<p class="gr-sub">${greetingPick(GREETING_DAY_LINES, 'day')}</p>${cta('Saisir mes tâches')}`;
  } else if (mood === 'late') {
    title = `${name}, il est déjà ${now.getHours()}h !`;
    body = `<p class="gr-sub">${done
      ? `Votre journée n'est pas complète : il manque encore <b>${hoursText(left)}</b>.`
      : `Vos tâches d'aujourd'hui ne sont <b>toujours pas saisies</b>.`} Ne partez pas sans les avoir remplies&nbsp;!</p>
      ${cta('Saisir maintenant')}`;
  } else if (party) {
    const [text, author] = greetingPick(GREETING_QUOTES, 'quote');
    if (mood === 'extra') {
      title = `Incroyable ${name}, vous êtes en feu !`;
      body = `<p class="gr-sub"><b>${hoursText(done)}</b> aujourd'hui, soit <b>${hoursText(done - goal)}</b> de plus que prévu. Chapeau ! Pensez aussi à souffler un peu.</p>`;
    } else {
      title = `Bravo ${name}, journée complète !`;
      body = `<p class="gr-sub"><b>${hoursText(done)}</b> saisies aujourd'hui. Merci, c'est du beau travail.</p>`;
    }
    body += `
      <blockquote class="gr-quote">« ${escapeHtml(text)} »${author ? `<cite>— ${escapeHtml(author)}</cite>` : ''}</blockquote>`;
  } else {
    title = absent ? `Bon repos, ${name}` : `Bon week-end, ${name} !`;
    body = `<p class="gr-sub">${absent
      ? 'Vous êtes déclaré(e) absent(e) aujourd\'hui. On se retrouve à votre retour.'
      : 'Pas de saisie prévue aujourd\'hui. Profitez-en pour recharger les batteries.'}</p>`;
  }

  const ratio = goal ? Math.min(1, done / goal) : 0;
  const signature = [mood, title, body, kicker, done, goal].join('|');
  if (signature === greetingSignature) return;
  greetingSignature = signature;
  const C = 2 * Math.PI * 40;
  const emoji = GREETING_EMOJI[mood];
  box.className = `gr ${party ? 'gr--done ' : ''}gr--${mood}`;
  box.innerHTML = `
    <canvas class="gr-canvas" aria-hidden="true"></canvas>
    <button type="button" class="gr-emoji" data-gr="emoji" tabindex="${party ? 0 : -1}"
      ${party ? 'title="Encore un feu d\'artifice !"' : 'aria-hidden="true"'}>
      <img src="${emoji.src}" alt="${emoji.alt}" draggable="false">
      <span class="gr-shadow"></span>
    </button>
    <div class="gr-text">
      <div class="gr-kicker">${escapeHtml(kicker)}</div>
      <h2 class="gr-title">${title}</h2>
      ${body}
    </div>
    <div class="gr-ring" title="${hoursText(done)} saisies sur ${hoursText(goal)} prévues aujourd'hui">
      <svg viewBox="0 0 96 96" aria-hidden="true">
        <circle class="track" cx="48" cy="48" r="40"/>
        <circle class="bar" cx="48" cy="48" r="40" stroke-dasharray="${C}" stroke-dashoffset="${C}"/>
      </svg>
      <div class="gr-ring-label"><b>${goal ? Math.round((done / goal) * 100) : 100}%</b><span>${hoursText(done)} / ${hoursText(goal)}</span></div>
    </div>`;

  // Emoji local introuvable : on retombe sur l'emoji système
  const img = box.querySelector('.gr-emoji img');
  img.addEventListener('error', () => {
    img.replaceWith(Object.assign(document.createElement('span'), { className: 'gr-fallback', textContent: emoji.alt }));
  }, { once: true });

  requestAnimationFrame(() => {
    const bar = box.querySelector('.gr-ring .bar');
    if (bar) bar.style.strokeDashoffset = String(C * (1 - ratio));
  });

  const previous = greetingMood;
  greetingMood = mood;
  stopGreetingShow();
  if (party && !greetingReducedMotion()) {
    greetingShow = new Fireworks(box.querySelector('.gr-canvas'), { duration: 9000, rate: 650 });
    // Première fois aujourd'hui que la journée est complète : feu d'artifice plein écran
    const key = `greeting-celebrated:${user.nom}`;
    if (previous && previous !== 'done' && previous !== 'extra' && localStorage.getItem(key) !== todayISO()) {
      localStorage.setItem(key, todayISO());
      celebrateFullScreen();
    } else if (!previous) {
      localStorage.setItem(key, todayISO());
    }
  }
}

function stopGreetingShow() {
  greetingShow?.stop();
  greetingShow = null;
}

function celebrateFullScreen() {
  const canvas = document.createElement('canvas');
  canvas.className = 'gr-overlay';
  document.body.appendChild(canvas);
  new Fireworks(canvas, {
    duration: 5500, rate: 260, burst: 4,
    colors: ['#ff4d6d', '#ffb703', '#0099CE', '#2E9E5B', '#9b5de5', '#f15bb5'], // visibles sur fond clair
    onEnd: () => canvas.remove()
  });
}

$id('greeting')?.addEventListener('click', e => {
  const target = e.target.closest('[data-gr]');
  if (!target) return;
  if (target.dataset.gr === 'new') {
    $id('saisieTabBtn')?.click();
    $id('newEntryBtn')?.click();
  } else if (target.dataset.gr === 'emoji' && ['done', 'extra'].includes(greetingMood) && !greetingReducedMotion()) {
    stopGreetingShow();
    greetingShow = new Fireworks($id('greeting').querySelector('.gr-canvas'), { duration: 6000, rate: 300, burst: 3 });
  }
});

// Passage de 17h, changement de jour…
setInterval(() => {
  if (!greetingEntries) return;
  if (greetingDay !== todayISO()) fetchGreetingEntries();
  else renderGreeting();
}, GREETING_TICK_MS);

// ───────── Feu d'artifice (canvas, fond transparent) ─────────
const FIREWORK_COLORS = ['#ffd166', '#ff6b6b', '#ff8fab', '#8be9ff', '#7cf29a', '#c3a6ff', '#ffffff', '#ffa94d'];

class Fireworks {
  constructor(canvas, { duration = 8000, rate = 600, burst = 1, colors = FIREWORK_COLORS, onEnd = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.rockets = [];
    this.sparks = [];
    this.rate = rate;
    this.colors = colors;
    this.onEnd = onEnd;
    this.until = performance.now() + duration;
    this.nextLaunch = 0;
    this.running = true;
    this.resize();
    for (let i = 0; i < burst; i++) this.launch(0.2 + 0.6 * Math.random());
    this.frame = this.frame.bind(this);
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.canvas.getBoundingClientRect();
    this.w = width;
    this.h = height;
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  launch(xRatio = Math.random()) {
    const x = this.w * (0.1 + 0.8 * xRatio);
    const peak = this.h * (0.12 + 0.35 * Math.random());
    // Vitesse initiale pour atteindre le sommet visé (v² = 2·g·d)
    const vy = -Math.sqrt(2 * 520 * (this.h - peak));
    this.rockets.push({ x, y: this.h + 4, vx: (Math.random() - 0.5) * 60, vy, color: this.color() });
  }

  color() {
    return this.colors[Math.floor(Math.random() * this.colors.length)];
  }

  explode(r) {
    const count = 46 + Math.floor(Math.random() * 30);
    const speed = Math.min(this.h * (0.9 + Math.random() * 0.6), 420 + Math.random() * 120);
    const second = Math.random() < 0.4 ? this.color() : r.color;
    const ring = Math.random() < 0.3;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.15;
      const s = speed * (ring ? 0.95 + Math.random() * 0.1 : 0.25 + Math.random() * 0.75);
      this.sparks.push({
        x: r.x, y: r.y,
        px: r.x, py: r.y,
        vx: Math.cos(a) * s, vy: Math.sin(a) * s,
        life: 1, decay: 0.55 + Math.random() * 0.5,
        color: i % 3 ? r.color : second,
        twinkle: Math.random() < 0.3
      });
    }
  }

  frame(t) {
    if (!this.running) return;
    const dt = Math.min(0.05, (t - this.last) / 1000);
    this.last = t;
    const { ctx } = this;
    if (this.canvas.getBoundingClientRect().width !== this.w) this.resize();

    // Effacement progressif : les traînées s'estompent sans peindre de fond
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.globalCompositeOperation = 'lighter';

    if (t < this.until && t >= this.nextLaunch) {
      this.launch();
      this.nextLaunch = t + this.rate * (0.6 + Math.random() * 0.8);
    }

    this.rockets = this.rockets.filter(r => {
      const px = r.x;
      const py = r.y;
      r.vy += 520 * dt;
      r.x += r.vx * dt;
      r.y += r.vy * dt;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(r.x, r.y);
      ctx.stroke();
      if (r.vy >= -20) {
        this.explode(r);
        return false;
      }
      return true;
    });

    this.sparks = this.sparks.filter(s => {
      s.px = s.x;
      s.py = s.y;
      s.vx *= 1 - 2.2 * dt;            // frottement de l'air
      s.vy = s.vy * (1 - 2.2 * dt) + 160 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.life -= s.decay * dt;
      if (s.life <= 0) return false;
      const alpha = s.twinkle ? s.life * (0.4 + 0.6 * Math.random()) : s.life;
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.2 + s.life * 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(s.px, s.py);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      return true;
    });
    ctx.globalAlpha = 1;

    if (t >= this.until && !this.rockets.length && !this.sparks.length) {
      this.stop();
      this.onEnd?.();
      return;
    }
    requestAnimationFrame(this.frame);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.ctx.clearRect(0, 0, this.w, this.h);
  }
}
