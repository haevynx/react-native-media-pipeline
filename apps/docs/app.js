(() => {
  const COLOR_SCHEME_KEY = 'color-scheme';
  const LANG_KEY = 'docs-lang';
  const metaColorScheme = document.querySelector('meta[name="color-scheme"]');
  let currentLang = 'en';
  let activeSimKey = null;
  let activeStateKey = 'uploading';
  let activeCaseKey = 'A';

  // =========================================================================
  // 1. Two-state system-aware Theme Toggle (per modern-web-guidance)
  // =========================================================================
  function getEffectiveScheme() {
    const content = metaColorScheme?.getAttribute('content');
    if (content === 'dark' || content === 'light') {
      return content;
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyColorScheme(value) {
    if (!metaColorScheme) return;
    metaColorScheme.setAttribute('content', value || 'light dark');
  }

  const themeToggleBtn = document.getElementById('theme-toggle');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const current = getEffectiveScheme();
      const target = current === 'dark' ? 'light' : 'dark';
      const systemScheme = window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';

      try {
        if (target === systemScheme) {
          localStorage.removeItem(COLOR_SCHEME_KEY);
          applyColorScheme('light dark');
        } else {
          localStorage.setItem(COLOR_SCHEME_KEY, target);
          applyColorScheme(target);
        }
      } catch {
        applyColorScheme(target);
      }
    });
  }

  window.addEventListener('storage', (event) => {
    if (event.key === COLOR_SCHEME_KEY) {
      applyColorScheme(event.newValue || 'light dark');
    }
  });

  // =========================================================================
  // 2. Mobile Navigation Drawer
  // =========================================================================
  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileDrawer = document.getElementById('mobile-drawer');

  if (mobileMenuBtn && mobileDrawer) {
    mobileMenuBtn.addEventListener('click', () => {
      const isOpen = mobileDrawer.classList.toggle('open');
      mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
    });

    for (const link of mobileDrawer.querySelectorAll('a')) {
      link.addEventListener('click', () => {
        mobileDrawer.classList.remove('open');
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
      });
    }

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && mobileDrawer.classList.contains('open')) {
        mobileDrawer.classList.remove('open');
        mobileMenuBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // =========================================================================
  // 3. Package Manager Install Bar & Copy Helper
  // =========================================================================
  const PM_COMMANDS = {
    npm: 'npm install react-native-media-pipeline',
    pnpm: 'pnpm add react-native-media-pipeline',
    yarn: 'yarn add react-native-media-pipeline',
  };

  const installCmdEl = document.getElementById('install-cmd');
  const copyInstallBtn = document.getElementById('copy-install-btn');
  const installTabs = document.querySelectorAll('.install-tab');

  for (const tab of installTabs) {
    tab.addEventListener('click', () => {
      const pm = tab.dataset.pm;
      const cmd = PM_COMMANDS[pm] || PM_COMMANDS.npm;

      for (const t of installTabs) {
        const selected = t === tab;
        t.classList.toggle('active', selected);
        t.setAttribute('aria-selected', String(selected));
      }

      if (installCmdEl) {
        installCmdEl.innerHTML = `<span class="install-prompt">$</span>${cmd}`;
      }
      if (copyInstallBtn) {
        copyInstallBtn.dataset.copy = cmd;
      }
    });
  }

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }

    const labelSpan = button.querySelector('span');
    const prev = labelSpan ? labelSpan.textContent : button.textContent;
    button.classList.add('copied');
    if (labelSpan) {
      labelSpan.textContent =
        currentLang === 'vi' ? getViDict()?.hero?.copied || 'Đã chép' : 'Copied';
    }
    window.setTimeout(() => {
      button.classList.remove('copied');
      if (labelSpan) {
        labelSpan.textContent = prev;
      }
    }, 1600);
  }

  if (copyInstallBtn) {
    copyInstallBtn.addEventListener('click', () => {
      copyText(copyInstallBtn.dataset.copy || PM_COMMANDS.npm, copyInstallBtn);
    });
  }

  // =========================================================================
  // 4. Hero Interactive Recovery Simulator
  // =========================================================================
  const simStatePill = document.getElementById('sim-state-pill');
  const simProgressFill = document.getElementById('sim-progress-fill');
  const simProgressBar = document.getElementById('sim-progress-bar');
  const simSubstatus = document.getElementById('sim-substatus');
  const simLog = document.getElementById('sim-log');

  const SIM_SCENARIOS = {
    network: {
      state: 'retry_wait',
      progress: 68,
      substatus: 'Offline detected · Full-jitter backoff scheduled in 2.4s',
      logs: [
        ['warn', '[net]', 'Connection lost (NSURLErrorNetworkConnectionLost)'],
        ['info', '[core]', 'Classified retryable error -> transitioned to retry_wait'],
        ['ok', '[auth]', 'Next attempt will re-run resolveRequest() for fresh token'],
      ],
    },
    kill: {
      state: 'verifying',
      progress: 100,
      substatus: 'App relaunched · Reconciler Case A matched SQLite transfer',
      logs: [
        ['warn', '[os]', 'JS runtime terminated while app was backgrounded'],
        ['ok', '[native]', 'URLSessionTaskDelegate wrote completed row to SQLite WAL'],
        ['info', '[boot]', 'pipeline.initialize() ran Case A -> verifyResponse()'],
      ],
    },
    complete: {
      state: 'completed',
      progress: 100,
      substatus: 'Verified HTTP 200 · Staged workingUri cleaned up',
      logs: [
        ['ok', '[verify]', 'verifyS3Response() confirmed ETag & HTTP 200'],
        ['info', '[stage]', 'Removed temporary workingUri from app cache'],
        ['ok', '[done]', 'Job transitioned to completed · 0 duplicate uploads'],
      ],
    },
  };

  function getViDict() {
    return window.RNMP_I18N?.vi || null;
  }

  function renderSimLogs(logs) {
    if (!simLog) return;
    simLog.innerHTML = logs
      .map(([kind, tag, text]) => {
        const cls = kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : '';
        return `<div class="sim-log-line"><span class="sim-log-tag ${cls}">${tag}</span><span>${text}</span></div>`;
      })
      .join('');
  }

  function renderSimScenario(key) {
    const scenario = SIM_SCENARIOS[key];
    if (!scenario || !simStatePill || !simProgressFill || !simSubstatus || !simLog) return;
    activeSimKey = key;

    const viScenario = currentLang === 'vi' ? getViDict()?.simScenarios?.[key] : null;
    simStatePill.textContent = scenario.state;
    simStatePill.className = `state-pill ${scenario.state}`;
    simProgressFill.style.width = `${scenario.progress}%`;
    if (simProgressBar) {
      simProgressBar.setAttribute('aria-valuenow', String(scenario.progress));
    }
    simSubstatus.textContent = viScenario ? viScenario.substatus : scenario.substatus;
    renderSimLogs(viScenario ? viScenario.logs : scenario.logs);
  }

  for (const btn of document.querySelectorAll('[data-sim]')) {
    btn.addEventListener('click', () => {
      renderSimScenario(btn.dataset.sim);
    });
  }

  // =========================================================================
  // 5. Interactive 10-State Machine Explorer
  // =========================================================================
  const STATE_INFO = {
    queued: {
      desc: 'Job has been persisted to OS SQLite WAL and waits for an available preparation slot (bounded by prepareConcurrency, default 2).',
      next: 'preparing, paused, cancelled',
      sqlite: 'media_jobs (status = "queued")',
    },
    preparing: {
      desc: 'Source file (file:// or Android content://) is staged into app-private storage and processed by configured processors (e.g. ImageIO / BitmapFactory downsample + EXIF strip).',
      next: 'ready, retry_wait, paused, failed, cancelled',
      sqlite: 'media_jobs (workingUri recorded on success)',
    },
    ready: {
      desc: 'Prepared workingUri is ready on disk and waits for an upload concurrency slot (bounded by concurrency, default 3).',
      next: 'uploading, paused, cancelled',
      sqlite: 'media_jobs (status = "ready")',
    },
    uploading: {
      desc: 'Staged file is handed to the native OS transfer engine (iOS URLSession or Android HttpURLConnection / WorkManager). Fresh auth headers or presigned URLs are resolved right before dispatch and never written to SQLite.',
      next: 'verifying, completed, retry_wait, paused, failed, cancelled',
      sqlite: 'media_jobs + media_transfers (WAL)',
    },
    verifying: {
      desc: 'Native transfer finished with HTTP response metadata. Core runs optional verifyResponse() (e.g. verifyS3Response) before marking the job complete.',
      next: 'completed, retry_wait, failed',
      sqlite: 'media_transfers (safe redacted headers & status)',
    },
    completed: {
      desc: 'Terminal success state. Staged temporary workingUri is cleaned up automatically while the persisted record remains queryable until pruned.',
      next: 'Terminal state (no outgoing transitions)',
      sqlite: 'media_jobs (completedAt timestamp)',
    },
    retry_wait: {
      desc: 'Retryable network or 5xx/429 error occurred. Core schedules full-jitter exponential backoff (respecting HTTP Retry-After). If workingUri was evicted by the OS, it re-prepares automatically.',
      next: 'preparing, ready, paused, cancelled',
      sqlite: 'media_jobs (nextRetryAt, attemptCount)',
    },
    paused: {
      desc: 'User or app paused the job. Any active native transfer is cancelled cleanly; resuming returns the job to the queue without losing metadata.',
      next: 'queued, ready, cancelled',
      sqlite: 'media_jobs (status = "paused")',
    },
    failed: {
      desc: 'Terminal failure after non-retryable error (e.g. 4xx validation error) or exhausted retry budget. Error payload is automatically redacted.',
      next: 'queued (via explicit pipeline.retry(jobId))',
      sqlite: 'media_jobs (redacted lastError)',
    },
    cancelled: {
      desc: 'Terminal user-cancelled state. Cancels any live native OS task, deletes ephemeral Android 0600 handoff files, and removes staged workingUri.',
      next: 'Terminal state (no outgoing transitions)',
      sqlite: 'media_jobs (status = "cancelled")',
    },
  };

  const stateNodes = document.querySelectorAll('.state-node');
  const stateDetailName = document.getElementById('state-detail-name');
  const stateDetailDesc = document.getElementById('state-detail-desc');
  const stateDetailNext = document.getElementById('state-detail-next');
  const stateDetailSqlite = document.getElementById('state-detail-sqlite');

  function renderStateDetail(key) {
    const info = (currentLang === 'vi' ? getViDict()?.stateInfo?.[key] : null) || STATE_INFO[key];
    if (!info) return;
    activeStateKey = key;
    if (stateDetailName) stateDetailName.textContent = key;
    if (stateDetailDesc) stateDetailDesc.textContent = info.desc;
    if (stateDetailNext) stateDetailNext.textContent = info.next;
    if (stateDetailSqlite) stateDetailSqlite.textContent = info.sqlite;
  }

  for (const node of stateNodes) {
    node.addEventListener('click', () => {
      const key = node.dataset.state;
      if (!STATE_INFO[key]) return;

      for (const n of stateNodes) {
        n.classList.toggle('active', n === node);
      }
      renderStateDetail(key);
    });
  }

  // =========================================================================
  // 6. Startup Reconciliation Cases A-E Switcher
  // =========================================================================
  const RECONCILE_CASES = {
    A: {
      persisted:
        'Job row is still <code>uploading</code>, but native delegate wrote <code>completed</code> to <code>media_transfers</code> while JS was dead.',
      action:
        'Runs <code>verifyResponse()</code> (if configured) using persisted safe headers and response metadata, then cleans up the staged <code>workingUri</code>.',
      outcome:
        'Job transitions cleanly to <code>completed</code> and emits a completion event — zero duplicate uploads.',
    },
    B: {
      persisted:
        'Job row is <code>uploading</code>, and native transfer recorded <code>failed</code> in SQLite while the JS runtime was suspended.',
      action:
        'Classifies the recorded error against retry policy (checking retry budget, status code, and <code>Retry-After</code>).',
      outcome:
        'Schedules <code>retry_wait</code> with full-jitter backoff or transitions to terminal <code>failed</code>.',
    },
    C: {
      persisted:
        'Job row is <code>uploading</code> and a matching live OS task is still actively running in <code>URLSession</code> or <code>WorkManager</code>.',
      action:
        'Re-attaches JavaScript progress and completion event listeners to the existing native transfer ID.',
      outcome:
        'Live upload continues seamlessly with real-time progress — no interruption or duplicate transfer.',
    },
    D: {
      persisted:
        'Job is <code>uploading</code> or <code>preparing</code>, but no live OS task exists and no terminal transfer row was written (e.g. user force-quit or crash).',
      action:
        'Records <code>NATIVE_TASK_NOT_FOUND</code> and evaluates retry policy; re-prepares if <code>workingUri</code> is missing.',
      outcome:
        'Transitions to <code>retry_wait</code> (or <code>failed</code> if retries exhausted) so no job is ever stuck forever.',
    },
    E: {
      persisted:
        'A live OS background task exists for this <code>pipelineId</code> with no matching local job row in SQLite.',
      action: 'Cancels the orphaned native task scoped strictly to this <code>pipelineId</code>.',
      outcome:
        'Reclaims OS bandwidth/battery without touching tasks owned by any other <code>pipelineId</code>.',
    },
  };

  const caseTabs = document.querySelectorAll('.case-tab');
  const casePersisted = document.getElementById('case-persisted');
  const caseAction = document.getElementById('case-action');
  const caseOutcome = document.getElementById('case-outcome');

  function renderReconcileCase(key) {
    const data =
      (currentLang === 'vi' ? getViDict()?.reconcileCases?.[key] : null) || RECONCILE_CASES[key];
    if (!data) return;
    activeCaseKey = key;
    if (casePersisted) casePersisted.innerHTML = data.persisted;
    if (caseAction) caseAction.innerHTML = data.action;
    if (caseOutcome) caseOutcome.innerHTML = data.outcome;
  }

  for (const tab of caseTabs) {
    tab.addEventListener('click', () => {
      const key = tab.dataset.case;
      if (!RECONCILE_CASES[key]) return;

      for (const t of caseTabs) {
        const selected = t === tab;
        t.classList.toggle('active', selected);
        t.setAttribute('aria-selected', String(selected));
      }
      renderReconcileCase(key);
    });
  }

  // =========================================================================
  // 7. Accessible Docs Tabs (Keyboard Left/Right/Home/End)
  // =========================================================================
  const docsTabs = Array.from(document.querySelectorAll('.docs-tab'));
  const docsPanels = Array.from(document.querySelectorAll('.docs-panel'));

  function activateDocsTab(tab, focusTab = false) {
    const targetId = tab.getAttribute('aria-controls');
    for (const t of docsTabs) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
    }
    for (const panel of docsPanels) {
      panel.hidden = panel.id !== targetId;
    }
    if (focusTab) tab.focus();
  }

  docsTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateDocsTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        activateDocsTab(docsTabs[(index + 1) % docsTabs.length], true);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        activateDocsTab(docsTabs[(index - 1 + docsTabs.length) % docsTabs.length], true);
      } else if (event.key === 'Home') {
        event.preventDefault();
        activateDocsTab(docsTabs[0], true);
      } else if (event.key === 'End') {
        event.preventDefault();
        activateDocsTab(docsTabs[docsTabs.length - 1], true);
      }
    });
  });

  // =========================================================================
  // 8. Lightweight Zero-Dependency Syntax Highlighter & Code Copy Buttons
  // =========================================================================
  function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function highlightCode(source, lang) {
    const escaped = escapeHtml(source);
    if (lang === 'json') {
      return escaped
        .replace(
          /(&quot;|")([^"\\]*(?:\\.[^"\\]*)*)(")\s*:/g,
          '<span class="tok-prop">"$2"</span>:',
        )
        .replace(/:\s*("([^"\\]*(?:\\.[^"\\]*)*)")/g, ': <span class="tok-str">$1</span>')
        .replace(/\b(true|false|null)\b/g, '<span class="tok-kw">$1</span>')
        .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
    }

    // Tokenize comments, strings, keywords, numbers safely in one pass
    const tokenRegex =
      /(\/\/[^\n]*)|('(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*")|\b(import|export|from|const|let|async|await|return|func|true|false|null)\b|\b(\d+(?:\.\d+)?)\b/g;

    return escaped.replace(tokenRegex, (match, comment, str, kw, num) => {
      if (comment) return `<span class="tok-cm">${comment}</span>`;
      if (str) return `<span class="tok-str">${str}</span>`;
      if (kw) return `<span class="tok-kw">${kw}</span>`;
      if (num) return `<span class="tok-num">${num}</span>`;
      return match;
    });
  }

  for (const pre of document.querySelectorAll('.code-pre')) {
    const codeEl = pre.querySelector('code');
    if (!codeEl) continue;
    const raw = codeEl.textContent || '';
    pre.dataset.rawCode = raw;
    codeEl.innerHTML = highlightCode(raw, pre.dataset.lang || 'ts');
  }

  for (const btn of document.querySelectorAll('.code-copy-btn')) {
    btn.addEventListener('click', () => {
      const block = btn.closest('.code-block');
      const pre = block?.querySelector('.code-pre');
      const raw = pre?.dataset.rawCode || pre?.textContent || '';
      copyText(raw, btn);
    });
  }

  // =========================================================================
  // 9. English / Vietnamese Language Switcher (EN <-> VI)
  // =========================================================================
  const enCache = new WeakMap();
  const initialTitle = document.title;

  function setLocalized(el, value, isHtml = false) {
    if (!el) return;
    if (!enCache.has(el)) {
      enCache.set(el, isHtml ? el.innerHTML : el.textContent);
    }
    if (currentLang === 'vi' && value !== undefined) {
      if (isHtml) {
        el.innerHTML = value;
      } else {
        el.textContent = value;
      }
    } else {
      const original = enCache.get(el);
      if (isHtml) {
        el.innerHTML = original;
      } else {
        el.textContent = original;
      }
    }
  }

  const langToggleBtn = document.getElementById('lang-toggle');

  function applyLanguage(lang) {
    currentLang = lang === 'vi' ? 'vi' : 'en';
    document.documentElement.lang = currentLang;
    const vi = currentLang === 'vi' ? getViDict() : null;
    document.title = vi?.pageTitle || initialTitle;

    if (langToggleBtn) {
      langToggleBtn.textContent = currentLang === 'vi' ? 'EN' : 'VI';
      langToggleBtn.setAttribute(
        'aria-label',
        currentLang === 'vi' ? 'Switch to English' : 'Chuyển sang Tiếng Việt',
      );
    }

    // Navigation (desktop & mobile)
    const navKeys = ['architecture', 'capabilities', 'compare', 'docs', 'packages'];
    for (const container of [
      document.querySelector('.nav-links'),
      document.getElementById('mobile-drawer'),
    ]) {
      if (!container) continue;
      const links = container.querySelectorAll('a');
      navKeys.forEach((k, idx) => {
        setLocalized(links[idx], vi?.nav?.[k]);
      });
    }

    // Hero
    setLocalized(document.querySelector('.hero-pill span:last-child'), vi?.hero?.pill);
    setLocalized(document.querySelector('.hero-title'), vi?.hero?.titleHtml, true);
    setLocalized(document.querySelector('.hero-subtitle'), vi?.hero?.subtitle);
    setLocalized(document.querySelector('.install-badge'), vi?.hero?.installBadge);
    setLocalized(document.querySelector('.hero-ctas .btn-primary span'), vi?.hero?.ctaDocs);
    setLocalized(document.querySelector('.hero-ctas .btn-secondary span'), vi?.hero?.ctaArch);

    for (const copyLabel of document.querySelectorAll('.copy-btn span')) {
      setLocalized(copyLabel, vi?.hero?.copy);
    }

    // Simulator buttons & initial state
    setLocalized(document.querySelector('[data-sim="network"]'), vi?.hero?.simBtnNetwork);
    setLocalized(document.querySelector('[data-sim="kill"]'), vi?.hero?.simBtnKill);
    setLocalized(document.querySelector('[data-sim="complete"]'), vi?.hero?.simBtnComplete);
    setLocalized(document.getElementById('sim-meta'), vi?.hero?.simInitialMeta);

    if (activeSimKey) {
      renderSimScenario(activeSimKey);
    } else {
      setLocalized(simSubstatus, vi?.hero?.simInitialSub);
      if (vi?.hero?.simInitialLogs) {
        if (simLog && !enCache.has(simLog)) {
          enCache.set(simLog, simLog.innerHTML);
        }
        renderSimLogs(vi.hero.simInitialLogs);
      } else if (simLog && enCache.has(simLog)) {
        simLog.innerHTML = enCache.get(simLog);
      }
    }

    // Metrics
    const metricCards = document.querySelectorAll('.metric-card');
    const metricMap = [
      ['testsVal', 'testsLabel'],
      ['rnVal', 'rnLabel'],
      ['sqliteVal', 'sqliteLabel'],
      ['secretsVal', 'secretsLabel'],
    ];
    metricMap.forEach(([vKey, lKey], idx) => {
      const card = metricCards[idx];
      if (!card) return;
      setLocalized(card.querySelector('.metric-value'), vi?.metrics?.[vKey]);
      setLocalized(card.querySelector('.metric-label'), vi?.metrics?.[lKey]);
    });

    // Architecture section
    const archSection = document.getElementById('architecture');
    if (archSection) {
      setLocalized(archSection.querySelector('.section-eyebrow'), vi?.arch?.eyebrow);
      setLocalized(archSection.querySelector('.section-title'), vi?.arch?.title);
      setLocalized(archSection.querySelector('.section-desc'), vi?.arch?.descHtml, true);
      const panelTitles = archSection.querySelectorAll('.arch-panel-title');
      const panelHints = archSection.querySelectorAll('.arch-hint');
      setLocalized(panelTitles[0], vi?.arch?.smTitle);
      setLocalized(panelHints[0], vi?.arch?.smHint);
      setLocalized(panelTitles[1], vi?.arch?.recTitle);
      setLocalized(panelHints[1], vi?.arch?.recHint);

      const metaKeys = archSection.querySelectorAll('.meta-key');
      setLocalized(metaKeys[0], vi?.arch?.allowedLabel);
      setLocalized(metaKeys[1], vi?.arch?.sqliteLabel);

      for (const tab of caseTabs) {
        setLocalized(tab, vi?.arch?.caseTabs?.[tab.dataset.case]);
      }
      const stepLabels = archSection.querySelectorAll('.case-step-label');
      setLocalized(stepLabels[0], vi?.arch?.caseLabels?.step1);
      setLocalized(stepLabels[1], vi?.arch?.caseLabels?.step2);
      setLocalized(stepLabels[2], vi?.arch?.caseLabels?.step3);
    }

    renderStateDetail(activeStateKey);
    renderReconcileCase(activeCaseKey);

    // Capabilities Bento Grid
    const capSection = document.getElementById('capabilities');
    if (capSection) {
      setLocalized(capSection.querySelector('.section-eyebrow'), vi?.cap?.eyebrow);
      setLocalized(capSection.querySelector('.section-title'), vi?.cap?.title);
      setLocalized(capSection.querySelector('.section-desc'), vi?.cap?.desc);
      const cards = capSection.querySelectorAll('.bento-card');
      cards.forEach((card, idx) => {
        setLocalized(card.querySelector('h3'), vi?.cap?.cards?.[idx]?.title);
        setLocalized(card.querySelector('p'), vi?.cap?.cards?.[idx]?.descHtml, true);
      });
    }

    // Comparison Table
    const compareSection = document.getElementById('compare');
    if (compareSection) {
      setLocalized(compareSection.querySelector('.section-eyebrow'), vi?.compare?.eyebrow);
      setLocalized(compareSection.querySelector('.section-title'), vi?.compare?.title);
      setLocalized(compareSection.querySelector('.section-desc'), vi?.compare?.descHtml, true);
      const headers = compareSection.querySelectorAll('thead th');
      setLocalized(headers[0], vi?.compare?.colFeature);
      setLocalized(headers[2], vi?.compare?.colDiy);

      const rows = compareSection.querySelectorAll('tbody tr');
      rows.forEach((row, idx) => {
        const viRow = vi?.compare?.rows?.[idx];
        const cells = row.querySelectorAll('td');
        setLocalized(cells[0], viRow?.[0]);
        setLocalized(cells[1]?.querySelector('.cell-status span'), viRow?.[1]);
        setLocalized(cells[2]?.querySelector('.cell-status span'), viRow?.[2]);
      });
    }

    // Docs section
    const docsSection = document.getElementById('docs');
    if (docsSection) {
      setLocalized(docsSection.querySelector('.section-eyebrow'), vi?.docs?.eyebrow);
      setLocalized(docsSection.querySelector('.section-title'), vi?.docs?.title);
      setLocalized(docsSection.querySelector('.section-desc'), vi?.docs?.desc);

      const tabMap = [
        ['tab-quickstart', 'panel-quickstart', 'quickstart'],
        ['tab-hooks', 'panel-hooks', 'hooks'],
        ['tab-expo', 'panel-expo', 'expo'],
        ['tab-image-s3', 'panel-image-s3', 'imageS3'],
        ['tab-background', 'panel-background', 'background'],
        ['tab-devtools', 'panel-devtools', 'devtools'],
      ];
      for (const [tabId, panelId, key] of tabMap) {
        setLocalized(document.getElementById(tabId), vi?.docs?.tabs?.[key]);
        const panel = document.getElementById(panelId);
        setLocalized(panel?.querySelector('.docs-panel-intro'), vi?.docs?.intros?.[key], true);
      }

      const bgPanel = document.getElementById('panel-background');
      if (bgPanel) {
        setLocalized(bgPanel.querySelector('thead th'), vi?.docs?.bgTable?.colScenario);
        const bgRows = bgPanel.querySelectorAll('tbody tr');
        bgRows.forEach((row, idx) => {
          const viRow = vi?.docs?.bgTable?.rows?.[idx];
          const cells = row.querySelectorAll('td');
          setLocalized(cells[0], viRow?.[0]);
          setLocalized(cells[1], viRow?.[1], true);
          setLocalized(cells[2], viRow?.[2], true);
        });
        setLocalized(bgPanel.querySelector('.callout'), vi?.docs?.bgTable?.calloutHtml, true);
      }
    }

    // Packages section
    const pkgSection = document.getElementById('packages');
    if (pkgSection) {
      setLocalized(pkgSection.querySelector('.section-eyebrow'), vi?.packages?.eyebrow);
      setLocalized(pkgSection.querySelector('.section-title'), vi?.packages?.title);
      setLocalized(pkgSection.querySelector('.section-desc'), vi?.packages?.desc);
      const pkgDescs = pkgSection.querySelectorAll('.pkg-desc');
      pkgDescs.forEach((el, idx) => {
        setLocalized(el, vi?.packages?.descs?.[idx], true);
      });
    }

    // Footer
    setLocalized(document.querySelector('.footer-note'), vi?.footer?.note);
    const footerLinks = document.querySelectorAll('.footer-links a');
    setLocalized(footerLinks[2], vi?.footer?.roadmap);
    setLocalized(footerLinks[3], vi?.footer?.contributing);
    setLocalized(footerLinks[4], vi?.footer?.security);
  }

  if (langToggleBtn) {
    langToggleBtn.addEventListener('click', () => {
      const next = currentLang === 'vi' ? 'en' : 'vi';
      try {
        localStorage.setItem(LANG_KEY, next);
      } catch {}
      applyLanguage(next);
    });
  }

  window.addEventListener('storage', (event) => {
    if (event.key === LANG_KEY) {
      applyLanguage(event.newValue === 'vi' ? 'vi' : 'en');
    }
  });

  try {
    const savedLang = localStorage.getItem(LANG_KEY);
    if (savedLang === 'vi') {
      applyLanguage('vi');
    }
  } catch {}
})();
