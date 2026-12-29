import { AGENTS, COPY, getInstallSpec } from './i18n.js';

const STAGE_STICKERS = [
  './stickers/stage-skp.png',
  './stickers/stage-cycles.png',
  './stickers/stage-web.png',
];

function detectInitialLang() {
  const fromUrl = new URLSearchParams(window.location.search).get('lang');
  if (fromUrl === 'es' || fromUrl === 'en') return fromUrl;
  try {
    const saved = window.localStorage.getItem('render-fit-lang');
    if (saved === 'es' || saved === 'en') return saved;
  } catch {
    // storage disabled
  }
  return navigator.language?.toLowerCase().startsWith('en') ? 'en' : 'es';
}

function detectInitialOs() {
  return /Win/i.test(navigator.platform || navigator.userAgent || '') ? 'windows' : 'macos';
}

const state = {
  lang: detectInitialLang(),
  os: detectInitialOs(),
  agentId: 'claude',
  hotspotIdx: 0,
  workflowIdx: 0,
  demoController: null,
  demoLoading: false,
};

function pick(obj, dotted) {
  return dotted.split('.').reduce((acc, key) => (acc ? acc[key] : undefined), obj);
}

function bindRovingTabs(container, onSelect) {
  container.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const buttons = [...container.querySelectorAll('button[role="tab"]')];
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement);
    if (current < 0) return;
    e.preventDefault();
    const next = (current + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    onSelect(next, buttons[next]);
  });
}

function renderTable(tableEl, headers, rows) {
  tableEl.replaceChildren();
  const thead = document.createElement('thead');
  const trHead = document.createElement('tr');
  for (const h of headers) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = h;
    trHead.append(th);
  }
  thead.append(trHead);

  const tbody = document.createElement('tbody');
  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const cell of row) {
      const td = document.createElement('td');
      td.textContent = cell;
      tr.append(td);
    }
    tbody.append(tr);
  }
  tableEl.append(thead, tbody);
}

function renderHotspots(t) {
  const wrap = document.getElementById('hotspot-tabs');
  const detail = document.getElementById('hotspot-detail');
  wrap.replaceChildren();
  t.hero.hotspots.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.id = `hotspot-tab-${item.id}`;
    btn.setAttribute('aria-selected', String(idx === state.hotspotIdx));
    btn.tabIndex = idx === state.hotspotIdx ? 0 : -1;
    const strong = document.createElement('strong');
    strong.textContent = item.tag;
    const span = document.createElement('span');
    span.textContent = item.label;
    btn.append(strong, span);
    btn.addEventListener('click', () => {
      state.hotspotIdx = idx;
      renderHotspots(COPY[state.lang]);
    });
    wrap.append(btn);
  });
  const active = t.hero.hotspots[state.hotspotIdx] || t.hero.hotspots[0];
  detail.textContent = active.detail;
  detail.setAttribute('aria-labelledby', `hotspot-tab-${active.id}`);
}

function renderPipeline(t) {
  const grid = document.getElementById('pipeline-grid');
  grid.replaceChildren();
  t.pipeline.stages.forEach((stage, idx) => {
    const card = document.createElement('article');
    card.className = 'stage-card';

    const top = document.createElement('div');
    top.className = 'stage-top';
    const num = document.createElement('span');
    num.className = 'stage-num';
    num.textContent = stage.num;
    const code = document.createElement('span');
    code.className = 'stage-code';
    code.textContent = stage.code;
    top.append(num, code);

    const art = document.createElement('div');
    art.className = 'stage-art';
    const img = document.createElement('img');
    img.className = 'pixel-sticker';
    img.src = STAGE_STICKERS[idx];
    img.alt = stage.alt;
    img.loading = 'lazy';
    art.append(img);

    const h3 = document.createElement('h3');
    h3.textContent = stage.title;
    const p = document.createElement('p');
    p.textContent = stage.body;
    const artifact = document.createElement('code');
    artifact.className = 'stage-artifact';
    artifact.textContent = stage.artifact;

    card.append(top, art, h3, p, artifact);
    grid.append(card);
  });
}

function renderWorkflow(t) {
  const tabs = document.getElementById('workflow-tabs');
  const panel = document.getElementById('workflow-panel');
  tabs.replaceChildren();
  t.workflow.steps.forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.id = `wf-tab-${idx}`;
    btn.setAttribute('aria-selected', String(idx === state.workflowIdx));
    btn.tabIndex = idx === state.workflowIdx ? 0 : -1;
    btn.textContent = step.tab;
    btn.addEventListener('click', () => {
      state.workflowIdx = idx;
      renderWorkflow(COPY[state.lang]);
    });
    tabs.append(btn);
  });

  const step = t.workflow.steps[state.workflowIdx] || t.workflow.steps[0];
  panel.replaceChildren();
  panel.setAttribute('aria-labelledby', `wf-tab-${state.workflowIdx}`);

  const userBubble = document.createElement('div');
  userBubble.className = 'bubble bubble-user';
  const userRole = document.createElement('span');
  userRole.className = 'bubble-role';
  userRole.textContent = state.lang === 'es' ? 'Vos' : 'You';
  const userText = document.createElement('p');
  userText.textContent = step.user;
  userBubble.append(userRole, userText);

  const agentBubble = document.createElement('div');
  agentBubble.className = 'bubble bubble-agent';
  const agentRole = document.createElement('span');
  agentRole.className = 'bubble-role';
  agentRole.textContent = 'Agent · render-fit';
  const agentText = document.createElement('p');
  agentText.textContent = step.agent;
  agentBubble.append(agentRole, agentText);

  const hood = document.createElement('div');
  hood.className = 'under-hood';
  hood.textContent = `$ ${step.cmd}`;

  panel.append(userBubble, agentBubble, hood);
}

function renderInstall(t) {
  const agentTabs = document.getElementById('agent-tabs');
  agentTabs.setAttribute('aria-label', t.install.agentAria);
  agentTabs.replaceChildren();
  AGENTS.forEach((agent) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    const selected = agent.id === state.agentId;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
    const label = document.createElement('span');
    label.textContent = agent.name;
    const small = document.createElement('small');
    small.textContent = agent.badge;
    btn.append(label, small);
    btn.addEventListener('click', () => {
      state.agentId = agent.id;
      renderInstall(COPY[state.lang]);
    });
    agentTabs.append(btn);
  });

  const osSwitch = document.getElementById('os-switch');
  osSwitch.setAttribute('aria-label', t.install.osAria);
  for (const btn of osSwitch.querySelectorAll('button[data-os]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.os === state.os));
  }

  const spec = getInstallSpec(state.agentId, state.os, state.lang);
  document.getElementById('install-prompt-code').textContent = spec.agentPrompt;
  document.getElementById('install-primary-label').textContent = spec.primaryLabel;
  document.getElementById('install-primary-code').textContent = spec.primaryCode;

  const altWrap = document.getElementById('install-alt-wrap');
  if (spec.altCode) {
    altWrap.hidden = false;
    document.getElementById('install-alt-label').textContent = spec.altLabel;
    document.getElementById('install-alt-code').textContent = spec.altCode;
  } else {
    altWrap.hidden = true;
  }

  document.getElementById('install-invoke-cmd').textContent = spec.invokeCommand;
  document.getElementById('install-invoke-hint').textContent = spec.invokeHint;

  for (const copyBtn of document.querySelectorAll('.copy-btn')) {
    if (copyBtn.dataset.copied !== 'true') {
      copyBtn.textContent = t.install.copy;
    }
  }
}

function renderDemoCopy(t) {
  const controls = document.getElementById('demo-controls');
  controls.replaceChildren();
  for (const item of t.demo.controls) {
    const li = document.createElement('li');
    const kbd = document.createElement('kbd');
    kbd.textContent = item.keys;
    li.append(kbd, document.createTextNode(item.action));
    controls.append(li);
  }
  document.getElementById('demo-places').setAttribute('aria-label', t.demo.placesAria);

  if (state.demoController) {
    state.demoController.setLanguage(state.lang, t.demo);
  } else {
    // Show preview room chips even before WebGL launches so DOM carries full spatial context
    const placesNav = document.getElementById('demo-places');
    placesNav.replaceChildren();
    Object.entries(t.demo.placeNames).forEach(([rawName, localized], idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.place = rawName;
      btn.textContent = localized;
      btn.setAttribute('aria-pressed', String(idx === 0));
      btn.addEventListener('click', () => launchDemo(rawName));
      placesNav.append(btn);
    });
  }
}

function applyLanguage(lang) {
  state.lang = lang;
  const t = COPY[lang];
  document.documentElement.lang = lang;
  document.title = t.metaTitle;
  try {
    window.localStorage.setItem('render-fit-lang', lang);
  } catch {
    // ignore storage restriction
  }

  document.getElementById('lang-group').setAttribute('aria-label', t.nav.langAria);
  for (const btn of document.querySelectorAll('#lang-group button[data-lang]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
  }

  for (const node of document.querySelectorAll('[data-i18n]')) {
    const val = pick(t, node.dataset.i18n);
    if (typeof val === 'string') node.textContent = val;
  }

  const pills = document.getElementById('hero-pills');
  pills.replaceChildren();
  for (const text of t.hero.pills) {
    const li = document.createElement('li');
    li.textContent = text;
    pills.append(li);
  }

  renderHotspots(t);
  renderPipeline(t);
  renderWorkflow(t);
  renderDemoCopy(t);
  renderInstall(t);
  renderTable(document.getElementById('draft-table'), t.specs.draftHeaders, t.specs.draftRows);
  renderTable(document.getElementById('budget-table'), t.specs.budgetHeaders, t.specs.budgetRows);
}

async function launchDemo(initialPlace = null) {
  if (state.demoController) {
    if (initialPlace) state.demoController.goToName(initialPlace);
    return;
  }
  if (state.demoLoading) return;
  state.demoLoading = true;
  const t = COPY[state.lang].demo;
  const statusEl = document.getElementById('demo-status');
  const launchBtn = document.getElementById('demo-launch-btn');
  statusEl.hidden = false;
  statusEl.textContent = t.loadingLabel;
  launchBtn.disabled = true;

  try {
    const { mountDemoViewer } = await import('./demo-viewer.js');
    state.demoController = await mountDemoViewer({
      shell: document.getElementById('demo-shell'),
      viewport: document.getElementById('demo-viewport'),
      canvas: document.getElementById('demo-canvas'),
      poster: document.getElementById('demo-poster'),
      stick: document.getElementById('demo-stick'),
      placesNav: document.getElementById('demo-places'),
      modeBtn: document.getElementById('demo-mode-btn'),
      fsBtn: document.getElementById('demo-fs-btn'),
      statusEl,
      lang: state.lang,
      demoCopy: t,
      initialPlace,
    });
  } catch (err) {
    console.warn('[demo] WebGL viewer unavailable:', err);
    statusEl.hidden = false;
    statusEl.textContent = COPY[state.lang].demo.fallbackNotice;
    launchBtn.hidden = true;
  } finally {
    state.demoLoading = false;
    launchBtn.disabled = false;
  }
}

function wireEvents() {
  for (const btn of document.querySelectorAll('#lang-group button[data-lang]')) {
    btn.addEventListener('click', () => applyLanguage(btn.dataset.lang));
  }

  for (const btn of document.querySelectorAll('#os-switch button[data-os]')) {
    btn.addEventListener('click', () => {
      state.os = btn.dataset.os;
      renderInstall(COPY[state.lang]);
    });
  }

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      const text = target.textContent || '';
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.append(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      btn.dataset.copied = 'true';
      btn.textContent = COPY[state.lang].install.copied;
      window.setTimeout(() => {
        delete btn.dataset.copied;
        btn.textContent = COPY[state.lang].install.copy;
      }, 1800);
    });
  });

  document.getElementById('demo-launch-btn').addEventListener('click', () => launchDemo());
  document.getElementById('hero-walk-btn').addEventListener('click', () => {
    document.getElementById('demo').scrollIntoView({ behavior: 'smooth', block: 'start' });
    launchDemo();
  });

  bindRovingTabs(document.getElementById('hotspot-tabs'), (idx) => {
    state.hotspotIdx = idx;
    renderHotspots(COPY[state.lang]);
  });
  bindRovingTabs(document.getElementById('workflow-tabs'), (idx) => {
    state.workflowIdx = idx;
    renderWorkflow(COPY[state.lang]);
  });
  bindRovingTabs(document.getElementById('agent-tabs'), (idx) => {
    state.agentId = AGENTS[idx].id;
    renderInstall(COPY[state.lang]);
  });
}

wireEvents();
applyLanguage(state.lang);
