// 「星球探索 · 拓星」四阶段阅读引导控制器（与 3D 星球检视画布、知乎一体化登录阅读、宇宙转场无缝协同）：
// 阶段 1: 前置知识背景调查（2~3 个简洁问题，评估前置储备）
// 阶段 2: 卫星扩展（搜索生成细分前置知识卫星，环绕在可拖拽 3D 星球周围，点击即可展开阅览）
// 阶段 3: 星球探索（主文章完整站内阅读页 + 右侧「卫星检视」页签，随时点击展开卫星小窗）
// 阶段 4: 星球开拓（回到 3D 星球检视页，点击「开拓」点亮星图中的对应星球）
import { cosmicTransition } from './cosmic-transition.js';
import { createPioneerPlanetViewer } from './pioneer-planet.js';

const $ = (id) => document.getElementById(id);

const STAGE_ORDER = ['survey', 'satellites', 'reading', 'pioneer'];
const CONTENT_TYPE_LABELS = {
  answer: '知乎回答',
  article: '知乎专栏',
  pin: '知乎想法',
  question: '知乎问题',
  zvideo: '知乎视频',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMetrics(item) {
  const parts = [];
  if (item?.voteCount != null) parts.push(`赞同 ${item.voteCount}`);
  if (item?.commentCount != null) parts.push(`评论 ${item.commentCount}`);
  if (item?.author) parts.push(`作者 ${item.author}`);
  return parts.join(' · ') || '知乎知识内容';
}

export function createPioneerController({ api, toast, onPioneerCompleted }) {
  const view = $('pioneerView');
  const planetCanvas = $('pioneerPlanetCanvas');
  const stageBody = $('pioneerStageBody');
  const satPopup = $('pioneerSatPopup');
  const readOverlay = $('pioneerReadOverlay');
  const readSatPopup = $('pioneerReadSatPopup');

  const state = {
    session: null,
    stage: 'survey', // survey | satellites | reading | pioneer
    answers: new Map(), // questionId -> 'none' | 'partial' | 'solid'
    activeSatId: null,
    qrTimer: null,
  };

  const viewer = createPioneerPlanetViewer(planetCanvas, {
    onSelectSatellite: (sat) => openInspectSatellitePopup(sat),
  });

  function isOpen() {
    return Boolean(view && !view.hidden);
  }

  function stopQrPoll() {
    if (state.qrTimer) {
      clearInterval(state.qrTimer);
      state.qrTimer = null;
    }
  }

  function closeInspectSatellitePopup() {
    if (satPopup) satPopup.hidden = true;
  }

  function closeReadSatellitePopup() {
    if (readSatPopup) readSatPopup.hidden = true;
  }

  function close() {
    stopQrPoll();
    closeInspectSatellitePopup();
    closeReadSatellitePopup();
    if (readOverlay) readOverlay.hidden = true;
    viewer.stop();
    if (view) view.hidden = true;
  }

  function updateStepperUI() {
    const activeIdx = STAGE_ORDER.indexOf(state.stage);
    document.querySelectorAll('[data-pstage]').forEach((el) => {
      const idx = STAGE_ORDER.indexOf(el.dataset.pstage);
      el.classList.toggle('active', idx === activeIdx);
      el.classList.toggle('done', idx >= 0 && idx < activeIdx);
    });
  }

  function renderSatellitePopupContent(container, sat, onClose) {
    if (!container || !sat) return;
    const sourcesHtml = (sat.sources || []).length
      ? `<div class="psat-sources">
           <span class="warp-block-label">知乎检索参考来源</span>
           <ul>${sat.sources
             .map((src) =>
               src.url
                 ? `<li><a href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.title)} ↗</a>${src.author ? ` <em>· ${escapeHtml(src.author)}</em>` : ''}</li>`
                 : `<li>${escapeHtml(src.title)}</li>`,
             )
             .join('')}</ul>
         </div>`
      : '';

    const takeawaysHtml = (sat.keyTakeaways || [])
      .map((t) => `<li>${escapeHtml(t)}</li>`)
      .join('');

    container.innerHTML = `
      <div class="psat-head">
        <div>
          <span class="explore-kicker">KNOWLEDGE SATELLITE · 知识卫星导读</span>
          <h3 class="psat-title">${escapeHtml(sat.name)}</h3>
        </div>
        <button type="button" class="explore-close psat-close-btn" aria-label="关闭卫星知识小窗">×</button>
      </div>
      <div class="psat-scroll">
        <div class="warp-block gain">
          <span class="warp-block-label">为何需要它</span>
          <p class="warp-block-text">${escapeHtml(sat.whyNeeded || '')}</p>
        </div>
        <div class="psat-explain">${escapeHtml(sat.coreExplanation || '')}</div>
        ${takeawaysHtml ? `<div class="psat-takeaways"><span class="warp-block-label">核心要点</span><ul>${takeawaysHtml}</ul></div>` : ''}
        ${sourcesHtml}
      </div>
    `;
    container.querySelector('.psat-close-btn')?.addEventListener('click', onClose);
  }

  function markSatelliteRead(satId) {
    const sats = state.session?.satellites || [];
    const target = sats.find((s) => s.id === satId);
    if (target) {
      target.read = true;
      viewer.setSatellites(sats);
    }
  }

  function openInspectSatellitePopup(sat) {
    if (!sat || !satPopup) return;
    state.activeSatId = sat.id;
    markSatelliteRead(sat.id);
    renderSatellitePopupContent(satPopup, sat, closeInspectSatellitePopup);
    satPopup.hidden = false;
    if (state.stage === 'satellites') renderStagePanel();
  }

  function openReadSatellitePopup(sat) {
    if (!sat || !readSatPopup) return;
    state.activeSatId = sat.id;
    markSatelliteRead(sat.id);
    renderSatellitePopupContent(readSatPopup, sat, closeReadSatellitePopup);
    readSatPopup.hidden = false;
    renderReadingSidebar();
  }

  function renderStagePanel() {
    const s = state.session;
    if (!s || !stageBody) return;
    updateStepperUI();

    const preview = s.planetPreview || {};
    $('pioneerPlanetName').textContent = preview.knowledgePoint || '未知新星球';
    $('pioneerPlanetDomain').textContent = `${preview.domain || '前沿知识'} · ${s.sourceMode === 'frontier' ? '新星域拓星引导' : '跃迁拓星引导'}`;

    if (state.stage === 'survey') {
      viewer.setStage('survey');
      const prereqChips = (s.prerequisites || [])
        .map((p) => `<span class="pioneer-prereq-chip" title="${escapeHtml(p.reason || '')}">${escapeHtml(p.name)}</span>`)
        .join('');

      const qHtml = (s.surveyQuestions || [])
        .map((q, idx) => {
          const picked = state.answers.get(q.id) || '';
          const optsHtml = (q.options || [])
            .map(
              (opt) =>
                `<button type="button" class="psurvey-opt${picked === opt.level ? ' active' : ''}" data-qid="${escapeHtml(q.id)}" data-level="${escapeHtml(opt.level)}">${escapeHtml(opt.label)}</button>`,
            )
            .join('');
          return `
            <div class="psurvey-card">
              <div class="psurvey-q-head">
                <span class="warp-order-index">Q0${idx + 1}</span>
                <span class="psurvey-concept">${escapeHtml(q.concept)}</span>
              </div>
              <p class="psurvey-q-text">${escapeHtml(q.question)}</p>
              <div class="psurvey-opts">${optsHtml}</div>
            </div>
          `;
        })
        .join('');

      stageBody.innerHTML = `
        <div class="pstage-intro">
          <span class="explore-kicker">STAGE 01 · 前置知识背景调查</span>
          <h3 class="pstage-title">探索前，先校准你的前置知识储备</h3>
          <p class="pstage-desc">拓星 Agent 已预读《${escapeHtml((s.article?.title || '').slice(0, 32))}》，归纳出以下前置概念。回答 ${s.surveyQuestions.length} 个简短问题后，系统将为你针对性扩展环绕知识卫星。</p>
          ${prereqChips ? `<div class="pioneer-prereq-row">${prereqChips}</div>` : ''}
        </div>
        <div class="psurvey-list">${qHtml}</div>
        <div class="pstage-footer">
          <button type="button" class="node-card-collapse ks-warp-btn pioneer-primary-btn" id="pioneerSubmitSurveyBtn">提交调查 · 生成环绕知识卫星 →</button>
          <button type="button" class="reader-pill-btn" id="pioneerSkipToReadBtn">我已掌握，直接进入星球探索</button>
        </div>
      `;

      stageBody.querySelectorAll('.psurvey-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          const qid = btn.dataset.qid;
          const level = btn.dataset.level;
          state.answers.set(qid, level);
          stageBody.querySelectorAll(`.psurvey-opt[data-qid="${qid}"]`).forEach((b) => {
            b.classList.toggle('active', b.dataset.level === level);
          });
        });
      });

      $('pioneerSubmitSurveyBtn')?.addEventListener('click', handleSubmitSurvey);
      $('pioneerSkipToReadBtn')?.addEventListener('click', () => enterReadingStage());
      return;
    }

    if (state.stage === 'satellites') {
      viewer.setStage('satellites');
      const sats = s.satellites || [];
      const satCards = sats
        .map(
          (sat, i) => `
            <button type="button" class="psat-list-item${sat.read ? ' read' : ''}" data-satid="${escapeHtml(sat.id)}">
              <div class="psat-item-top">
                <span><span class="warp-order-index">SAT 0${i + 1}</span><strong>${escapeHtml(sat.name)}</strong></span>
                <span class="psat-badge ${sat.read ? 'done' : ''}">${sat.read ? '已阅 ✓' : '待阅 · 点击展开'}</span>
              </div>
              <p class="psat-item-why">${escapeHtml(sat.whyNeeded || '')}</p>
            </button>
          `,
        )
        .join('');

      stageBody.innerHTML = `
        <div class="pstage-intro">
          <span class="explore-kicker">STAGE 02 · 卫星扩展</span>
          <h3 class="pstage-title">知识卫星已进入星球轨道</h3>
          <p class="pstage-desc">${escapeHtml(s.knowledgeAssessment || '点击左侧 3D 轨道上的发光卫星，或点击下方卫星卡片，即可查阅由知乎搜索生成的细分前置知识。')}</p>
        </div>
        <div class="psat-list">${satCards || '<p class="ks-empty">暂无需要额外补齐的前置知识卫星，可直接进入主文探索。</p>'}</div>
        <div class="pstage-footer">
          <button type="button" class="node-card-collapse ks-warp-btn pioneer-primary-btn" id="pioneerEnterReadBtn">进入阶段 03 · 星球探索（阅读全文）→</button>
          <button type="button" class="reader-pill-btn" id="pioneerBackSurveyBtn">← 重新调整前置调查</button>
        </div>
      `;

      stageBody.querySelectorAll('.psat-list-item').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sat = sats.find((item) => item.id === btn.dataset.satid);
          if (sat) openInspectSatellitePopup(sat);
        });
      });

      $('pioneerEnterReadBtn')?.addEventListener('click', () => enterReadingStage());
      $('pioneerBackSurveyBtn')?.addEventListener('click', () => {
        closeInspectSatellitePopup();
        state.stage = 'survey';
        renderStagePanel();
      });
      return;
    }

    if (state.stage === 'pioneer') {
      viewer.setStage('pioneer');
      const sats = s.satellites || [];
      const readCount = sats.filter((x) => x.read).length;
      const destNote =
        s.sourceMode === 'frontier'
          ? '点击下方「开拓」后，将创建专属迷雾探索子星图并点亮第一颗种子星球。'
          : '点击下方「开拓」后，将把本帖写入用户数据库并立刻在星图中点亮这颗新星球。';

      stageBody.innerHTML = `
        <div class="pstage-intro">
          <span class="explore-kicker">STAGE 04 · 星球开拓</span>
          <h3 class="pstage-title">星球已觉醒，准备点亮星图</h3>
          <p class="pstage-desc">您已完成对「${escapeHtml(preview.knowledgePoint)}」的深度探索阅读。${destNote}</p>
        </div>
        <div class="ppioneer-summary-card">
          <span class="warp-block-label">即将点亮的知识点</span>
          <h4 class="ppioneer-kp">${escapeHtml(preview.knowledgePoint)}</h4>
          <p class="ppioneer-sum">${escapeHtml(preview.summary || '')}</p>
          <div class="ppioneer-meta-row">
            <span>所属领域：${escapeHtml(preview.domain || '前沿探索')}</span>
            <span>知识卫星：${readCount}/${sats.length} 已阅</span>
          </div>
        </div>
        <div class="pstage-footer">
          <button type="button" class="node-card-collapse ks-warp-btn pioneer-ignite-btn" id="pioneerCompleteBtn">✦ 星球开拓 · 点亮星图中的星球</button>
          <button type="button" class="reader-pill-btn" id="pioneerReReadBtn">← 返回文章再次阅览</button>
        </div>
      `;

      $('pioneerCompleteBtn')?.addEventListener('click', handleCompletePioneer);
      $('pioneerReReadBtn')?.addEventListener('click', () => enterReadingStage({ skipTransition: true }));
    }
  }

  async function handleSubmitSurvey() {
    const s = state.session;
    if (!s) return;
    const answers = (s.surveyQuestions || []).map((q) => ({
      questionId: q.id,
      level: state.answers.get(q.id) || 'partial',
    }));

    try {
      const res = await cosmicTransition.run(
        {
          mode: 'submap',
          kicker: 'SATELLITE SYNTHESIS · 正在扩展知识卫星',
          title: '正在为您生成环绕知识卫星',
          sub: '拓星 Agent 正在评估您的前置知识储备，并并行调用知乎搜索工具生成细分前置卫星内容...',
          minDurationMs: 760,
        },
        async () =>
          api('/api/exploration/pioneer/survey', {
            method: 'POST',
            body: { sessionId: s.sessionId, answers },
          }),
      );

      s.knowledgeAssessment = res.knowledgeAssessment;
      s.satellites = res.satellites || [];
      viewer.setSatellites(s.satellites);
      state.stage = 'satellites';
      renderStagePanel();
      toast(`已生成 ${s.satellites.length} 颗环绕知识卫星，点击任意卫星即可查阅！`);
    } catch (err) {
      toast(`生成知识卫星失败：${err.message}`);
    }
  }

  function renderReadingSidebar() {
    const listEl = $('pioneerReadSatList');
    if (!listEl || !state.session) return;
    const sats = state.session.satellites || [];
    if (!sats.length) {
      listEl.innerHTML = '<p class="ks-empty">本次探索未挂载额外前置卫星，可专注阅读主文章。</p>';
      return;
    }
    listEl.innerHTML = '';
    sats.forEach((sat, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pread-sat-btn${sat.read ? ' read' : ''}${state.activeSatId === sat.id && !readSatPopup.hidden ? ' active' : ''}`;
      btn.innerHTML = `
        <span class="pread-sat-code">SAT 0${idx + 1} · ${sat.read ? '已阅' : '点击展开'}</span>
        <strong class="pread-sat-name">${escapeHtml(sat.name)}</strong>
        <span class="pread-sat-why">${escapeHtml((sat.whyNeeded || '').slice(0, 38))}</span>
      `;
      btn.addEventListener('click', () => openReadSatellitePopup(sat));
      listEl.appendChild(btn);
    });
  }

  function renderReadingArticleContent() {
    const s = state.session;
    if (!s) return;
    const { viewer: acc, article, fullContentLoaded, requiresLogin } = s;

    const accChip = $('pioneerReadAccChip');
    const loginBtn = $('pioneerReadLoginBtn');
    if (acc?.loggedIn) {
      accChip.textContent = `已用知乎账号「${acc.nickname || '已认证'}」阅读`;
      accChip.className = 'reader-account-chip ok';
      loginBtn.hidden = true;
      $('pioneerReadQrBar').hidden = true;
      stopQrPoll();
    } else {
      accChip.textContent = '未登录预览态（扫码与采集模块共用账号）';
      accChip.className = 'reader-account-chip warn';
      loginBtn.hidden = false;
    }

    $('pioneerReadMeta').textContent = `${CONTENT_TYPE_LABELS[article.contentType] || '知乎内容'} · ${formatMetrics(article)}`;
    $('pioneerReadTitle').textContent = article.title;

    const qDetail = $('pioneerReadQuestion');
    if (article.questionDetailHtml) {
      qDetail.innerHTML = `<p class="warp-block-label">问题背景</p>${article.questionDetailHtml}`;
      qDetail.hidden = false;
    } else {
      qDetail.hidden = true;
      qDetail.innerHTML = '';
    }

    $('pioneerReadBody').innerHTML = article.contentHtml || `<p>${escapeHtml(article.briefSummary || '暂无正文')}</p>`;

    const statusNote = fullContentLoaded ? '已加载站内完整正文' : requiresLogin ? '扫码登录后可自动加载完整正文' : '已展示帖子节选';
    $('pioneerReadFoot').innerHTML = `
      <span>${escapeHtml(statusNote)}</span>
      ${article.url ? `<a href="${escapeHtml(article.url)}" target="_blank" rel="noopener noreferrer">知乎原网页 ↗</a>` : ''}
    `;

    renderReadingSidebar();
  }

  async function enterReadingStage({ skipTransition = false } = {}) {
    if (!state.session) return;
    closeInspectSatellitePopup();
    closeReadSatellitePopup();
    state.stage = 'reading';
    updateStepperUI();

    const showReader = () => {
      renderReadingArticleContent();
      if (readOverlay) {
        readOverlay.hidden = false;
        const scroller = $('pioneerReadScroll');
        if (scroller) scroller.scrollTop = 0;
      }
    };

    if (skipTransition) {
      showReader();
      return;
    }

    await cosmicTransition.run(
      {
        mode: 'warp',
        kicker: 'STAGE 03 · 星球探索着陆',
        title: `正在着陆「${(state.session.planetPreview?.knowledgePoint || '新星球').slice(0, 20)}」`,
        sub: '正在展开主文观测舱，您的知识卫星已同步挂载至右侧卫星检视页签...',
        minDurationMs: 560,
      },
      async () => {
        showReader();
      },
    );
  }

  async function returnToInspectForPioneer() {
    closeReadSatellitePopup();
    stopQrPoll();
    state.stage = 'pioneer';

    await cosmicTransition.run(
      {
        mode: 'submap',
        kicker: 'STAGE 04 · 返回星球检视轨道',
        title: '阅读完成 · 准备开拓点亮星球',
        sub: '正在升空回星球宇宙俯瞰视角，您可以点击「星球开拓」正式点亮星图...',
        minDurationMs: 520,
      },
      async () => {
        if (readOverlay) readOverlay.hidden = true;
        renderStagePanel();
      },
    );
  }

  async function startInlineQrLogin() {
    const qrBar = $('pioneerReadQrBar');
    const qrBox = $('pioneerReadQrBox');
    qrBar.hidden = false;
    qrBox.innerHTML = '<p class="ks-empty">正在提取知乎实时扫码二维码（与数据工作台共用登录态）...</p>';

    const renderQr = (url) => {
      qrBox.innerHTML = `
        <img src="${url}" alt="知乎登录二维码" class="reader-qr-img">
        <div>
          <p style="margin:0 0 6px;font-size:13px;color:#ffd27a">请用手机知乎 App 扫码登录</p>
          <p class="ks-empty">登录成功后自动以你的知乎账号重载完整正文。</p>
        </div>
      `;
    };

    try {
      const res = await api('/api/collection/qr-login', { method: 'POST' });
      if (res.loggedIn) {
        qrBar.hidden = true;
        await reloadArticle();
        return;
      }
      if (res.qrDataUrl) renderQr(res.qrDataUrl);
      stopQrPoll();
      state.qrTimer = setInterval(async () => {
        try {
          const snap = await api('/api/collection/qr-state');
          if (snap.loggedIn) {
            stopQrPoll();
            qrBar.hidden = true;
            toast(`已登录知乎（${snap.account?.nickname || '已认证'}），正在加载完整正文...`);
            await reloadArticle();
            return;
          }
          if (snap.qrDataUrl) renderQr(snap.qrDataUrl);
        } catch {
          // ignore
        }
      }, 2200);
    } catch (err) {
      qrBox.innerHTML = `<p class="ks-empty" style="color:#ff8f8f">${escapeHtml(err.message)}</p>`;
    }
  }

  async function reloadArticle() {
    if (!state.session) return;
    try {
      const reloaded = await api('/api/exploration/pioneer/reload-article', {
        method: 'POST',
        body: { sessionId: state.session.sessionId },
      });
      state.session.viewer = reloaded.viewer;
      state.session.fullContentLoaded = reloaded.fullContentLoaded;
      state.session.requiresLogin = reloaded.requiresLogin;
      state.session.article = reloaded.article;
      renderReadingArticleContent();
    } catch (err) {
      toast(`重载正文失败：${err.message}`);
    }
  }

  async function handleCompletePioneer() {
    const s = state.session;
    if (!s) return;
    const btn = $('pioneerCompleteBtn');
    if (btn) btn.disabled = true;
    viewer.triggerIgnition();

    try {
      const result = await cosmicTransition.run(
        {
          mode: 'frontier',
          kicker: 'PLANET IGNITION · 正在点亮知识星球',
          title: `点亮「${(s.planetPreview?.knowledgePoint || '新星球').slice(0, 20)}」`,
          sub:
            s.sourceMode === 'frontier'
              ? '正在将种子星球写入全新迷雾星图并驱散初始迷雾...'
              : '正在写入用户数据库、提炼星链拓扑并在三维星图中点亮新星球...',
          minDurationMs: 920,
        },
        async () =>
          api('/api/exploration/pioneer/complete', {
            method: 'POST',
            body: { sessionId: s.sessionId },
          }),
      );

      close();
      if (typeof onPioneerCompleted === 'function') {
        await onPioneerCompleted(result);
      }
    } catch (err) {
      toast(`点亮星球失败：${err.message}`);
      if (btn) btn.disabled = false;
    }
  }

  // 对外入口：从「跃迁」或「开拓新星域」启动四阶段拓星引导
  async function launch(payload, transitionCopy = {}) {
    const session = await cosmicTransition.run(
      {
        mode: payload.sourceMode === 'frontier' ? 'frontier' : 'warp',
        kicker: transitionCopy.kicker || 'PIONEER INITIATION · 启动拓星引导',
        title: transitionCopy.title || '正在扫描未知星球全貌',
        sub: transitionCopy.sub || '拓星 Agent 正在预读目标帖子，归纳学习所需前置知识并构建星球检视视图...',
        minDurationMs: 820,
      },
      async () =>
        api('/api/exploration/pioneer/start', {
          method: 'POST',
          body: payload,
        }),
    );

    state.session = session;
    state.stage = 'survey';
    state.answers = new Map();
    for (const q of session.surveyQuestions || []) {
      state.answers.set(q.id, 'partial');
    }
    state.activeSatId = null;

    closeInspectSatellitePopup();
    closeReadSatellitePopup();
    if (readOverlay) readOverlay.hidden = true;

    if (view) view.hidden = false;
    viewer.configure({
      seedKey: `${session.planetPreview?.knowledgePoint || ''}:${session.article?.key || ''}`,
      biomeTheme: session.planetPreview?.biomeTheme || 'golden_desert',
    });
    viewer.setSatellites([]);
    viewer.setStage('survey');
    viewer.start();
    renderStagePanel();
  }

  // 绑定固定控件事件
  $('pioneerCloseBtn')?.addEventListener('click', () => {
    close();
    toast('已暂离拓星检视，随时可再次开启探索');
  });
  $('pioneerFinishReadBtn')?.addEventListener('click', returnToInspectForPioneer);
  $('pioneerFinishReadBottomBtn')?.addEventListener('click', returnToInspectForPioneer);
  $('pioneerReadLoginBtn')?.addEventListener('click', startInlineQrLogin);
  $('pioneerReadBackInspectBtn')?.addEventListener('click', () => {
    closeReadSatellitePopup();
    if (readOverlay) readOverlay.hidden = true;
    state.stage = (state.session?.satellites || []).length > 0 ? 'satellites' : 'survey';
    renderStagePanel();
  });

  function handleEscape() {
    if (!isOpen()) return false;
    if (readSatPopup && !readSatPopup.hidden) {
      closeReadSatellitePopup();
      return true;
    }
    if (readOverlay && !readOverlay.hidden) {
      returnToInspectForPioneer();
      return true;
    }
    if (satPopup && !satPopup.hidden) {
      closeInspectSatellitePopup();
      return true;
    }
    close();
    return true;
  }

  function handleLoggedInEvent() {
    if (isOpen() && readOverlay && !readOverlay.hidden) {
      stopQrPoll();
      $('pioneerReadQrBar').hidden = true;
      reloadArticle();
    }
  }

  return {
    launch,
    close,
    isOpen,
    handleEscape,
    handleLoggedInEvent,
  };
}
