// 首次登录初始兴趣引导 Agent（远地点计划 2091 · 三轮递进式不重复引导）：
// - 第 1 轮（宏观大域）：固定给出 12 个覆盖面广的知识大类（科研、开发、经济、生活等）
// - 第 2 轮（动态细分）：根据用户第 1 轮所选大类与自定义方向，动态展开 12 个更具体的细分领域（如选「科学研究」展开数学、物理、计算机理论等）
// - 第 3 轮（知乎热议）：实时调用知乎搜索工具（searchTool.search）发掘当下讨论度最高的热门领域（12 个，严格不与前两轮重复），并绑定真实高互动知乎帖子
// - 任意轮次均支持用户自定义输入，由 Agent 调用知乎搜索工具构建该领域的初始数据
// - 3 轮完成后，将每轮初始数据与先前预拉取的 OAuth 收藏/创作数据整合为总数据，驱动星图流水线生成初始 3D 星图。

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contentUrl } from '../collector/history-data.mjs';
import { generateStructuredJson } from './llm.mjs';

export const ONBOARDING_TOTAL_ROUNDS = 3;
export const ONBOARDING_DOMAINS_PER_ROUND = 12;
export const ONBOARDING_INITIAL_MIN_RECORDS = 22;
export const ONBOARDING_INITIAL_MAX_RECORDS = 28;

const NOISE_RE = /明星八卦|出轨|离婚|热搜吃瓜|穿越|重生|爽文|网文|带货|引流|水贴/;

// ===== 第 1 轮：宏观大领域（固定 12 个）=====
export const ROUND1_MACRO_DOMAINS = Object.freeze([
  {
    id: 'macro-science',
    round: 1,
    name: '科学研究',
    en: 'SCIENTIFIC RESEARCH',
    tag: '宏观大类 · 基础前沿',
    desc: '数学物理、生命基因、天文宇宙与自然科学探索方法。',
    seeds: [
      {
        title: '科学方法论的演化：从可证伪性到大规模数据驱动的范式转移',
        summary: '梳理假设检验、对照实验、同行评审与 AI 辅助科学发现如何重塑现代基础研究边界。',
      },
      {
        title: '跨学科基础研究为何总能引爆技术奇点？从基础物理到信息革命',
        summary: '回顾量子力学、分子生物学与信息论如何从纯理论推演演化为改变世界的工程支柱。',
      },
    ],
  },
  {
    id: 'macro-dev',
    round: 1,
    name: '软件开发',
    en: 'SOFTWARE & DEV',
    tag: '宏观大类 · 工程技术',
    desc: '编程范式、系统架构、人工智能工程与开源软件生态。',
    seeds: [
      {
        title: '现代软件工程演进：模块化架构、自动化测试与可观测性体系',
        summary: '剖析高可靠软件系统如何在复杂业务迭代中保持可维护性、性能边界与工程稳定性。',
      },
      {
        title: 'AI 编程时代开发者的核心竞争力：系统抽象与架构权衡',
        summary: '探讨在代码生成工具普及的背景下，问题拆解、边界设计与系统调优为何愈发关键。',
      },
    ],
  },
  {
    id: 'macro-econ',
    round: 1,
    name: '经济金融',
    en: 'ECONOMICS & FINANCE',
    tag: '宏观大类 · 财富周期',
    desc: '宏观周期、市场博弈、资产配置与全球经贸规律。',
    seeds: [
      {
        title: '理解经济周期的核心框架：信用扩张、利率传导与通胀预期',
        summary: '从央行货币工具与居民企业资产负债表出发，建立观察宏观经济波动的系统视角。',
      },
      {
        title: '风险定价与复利逻辑：普通人理解金融市场的底层第一性原理',
        summary: '解析收益与波动率的对称关系、分散化配置原理及长期投资中的行为偏差陷阱。',
      },
    ],
  },
  {
    id: 'macro-life',
    round: 1,
    name: '生活美学',
    en: 'LIFESTYLE & LIVING',
    tag: '宏观大类 · 日常质感',
    desc: '美食风味、居住空间、深度旅行与高效生活方式。',
    seeds: [
      {
        title: '日常生活的设计哲学：如何通过环境秩序降低隐性决策损耗',
        summary: '结合空间动线规划、器物选择与习惯系统，探讨高质感日常生活背后的科学逻辑。',
      },
      {
        title: '慢下来观察世界：风味、旅行与城市漫步如何重建感知敏锐度',
        summary: '从感官体验与日常记录切入，理解高质量生活习惯如何反哺长期创造力与专注力。',
      },
    ],
  },
  {
    id: 'macro-humanities',
    round: 1,
    name: '人文历史',
    en: 'HUMANITIES & HISTORY',
    tag: '宏观大类 · 文明纵深',
    desc: '世界历史脉络、哲学思辨、文学叙事与东西方思想传统。',
    seeds: [
      {
        title: '长时段历史视角：地理、制度与技术如何共同塑造文明兴衰',
        summary: '突破单一事件叙事，从贸易网络、财政制度与知识传播重新理解人类文明演化。',
      },
      {
        title: '阅读经典人文著作的意义：在不确定的时代建立独立判断坐标',
        summary: '梳理哲学思辨、史学考据与文学隐喻如何帮助个体校准价值尺度与同理心。',
      },
    ],
  },
  {
    id: 'macro-society',
    round: 1,
    name: '社会心理',
    en: 'SOCIETY & PSYCHOLOGY',
    tag: '宏观大类 · 群体洞察',
    desc: '认知偏差、社会结构、传播舆论与人际行为规律。',
    seeds: [
      {
        title: '群体心理与信息茧房：数字时代公共舆论如何形成与极化',
        summary: '结合社会心理学实验与传播网络模型，剖析算法推荐下的从众效应与认知强化。',
      },
      {
        title: '看懂人际互动与社会契约：信任机制如何支撑大规模协作',
        summary: '探讨声誉系统、规范内化与共情能力在现代都市社会中的运作方式。',
      },
    ],
  },
  {
    id: 'macro-business',
    round: 1,
    name: '商业职场',
    en: 'BUSINESS & CAREER',
    tag: '宏观大类 · 组织增长',
    desc: '产品战略、商业模式、组织管理与职业跃迁方法。',
    seeds: [
      {
        title: '拆解可持续商业模式：网络效应、护城河与单位经济模型',
        summary: '分析优秀企业如何识别真实用户需求、建立供给侧壁垒并在竞争周期中保持韧性。',
      },
      {
        title: '高杠杆职业成长：从单点执行者迈向系统问题解决者',
        summary: '总结目标拆解、跨团队沟通、向上管理与复盘迭代的核心职场方法论。',
      },
    ],
  },
  {
    id: 'macro-art',
    round: 1,
    name: '艺术影视',
    en: 'ARTS & CINEMA',
    tag: '宏观大类 · 审美创造',
    desc: '电影语言、音乐声学、平面工业设计与当代视觉艺术。',
    seeds: [
      {
        title: '审美能力是可以训练的吗？构图、光影、节奏与叙事的底层文法',
        summary: '从视觉心理学与经典作品拆解出发，揭示影视、绘画与音乐共通的形式美规律。',
      },
      {
        title: '技术变革与艺术边界：从摄影术诞生到生成式影像时代',
        summary: '回顾媒介工具革新如何不断拓宽创作者的表达疆域并重塑艺术史叙事。',
      },
    ],
  },
  {
    id: 'macro-game',
    round: 1,
    name: '游戏与交互',
    en: 'GAMES & INTERACTION',
    tag: '宏观大类 · 玩法设计',
    desc: '核心玩法循环、关卡叙事、互动体验与游戏引擎技术。',
    seeds: [
      {
        title: '好游戏为何让人进入心流？难度曲线、正反馈循环与玩家能动性',
        summary: '拆解经典作品如何用规则约束激发创造性玩法，在挑战与掌控间取得精准平衡。',
      },
      {
        title: '交互设计作为第九艺术：空间叙事与系统涌现如何打动玩家',
        summary: '探讨无文字环境叙事、开放世界物理交互与多人博弈带来的独特沉浸体验。',
      },
    ],
  },
  {
    id: 'macro-health',
    round: 1,
    name: '医学健康',
    en: 'MEDICINE & HEALTH',
    tag: '宏观大类 · 生命科学',
    desc: '循证医学、运动营养、睡眠科学与长期身心健康管理。',
    seeds: [
      {
        title: '循证健康管理入门：睡眠节律、力量训练与代谢健康的底层证据',
        summary: '用临床随机对照研究视角分辨常见养生误区，建立可长期坚持的科学健康习惯。',
      },
      {
        title: '人体免疫与应激系统：长期压力如何影响神经内分泌平衡',
        summary: '解析皮质醇节律、炎症反应与自主神经调节机制，以及科学的压力恢复路径。',
      },
    ],
  },
  {
    id: 'macro-hardware',
    round: 1,
    name: '硬核制造',
    en: 'HARDWARE & INDUSTRY',
    tag: '宏观大类 · 工业智造',
    desc: '芯片半导体、机器人硬件、新能源汽车与航空航天工程。',
    seeds: [
      {
        title: '现代硬科技产业链纵览：精密制造、材料突破与供应链协同',
        summary: '剖析从芯片光刻、电池材料到机电一体化的工程门槛与规模化量产挑战。',
      },
      {
        title: '物理世界的工程美学：热力学、材料强度与控制理论的交汇',
        summary: '理解高速飞行器、人形机器人与精密仪器如何在极端物理约束下达成可靠性能。',
      },
    ],
  },
  {
    id: 'macro-education',
    round: 1,
    name: '教育与成长',
    en: 'EDUCATION & LEARNING',
    tag: '宏观大类 · 思维跃迁',
    desc: '高效学习科学、知识管理、逻辑表达与终身能力构建。',
    seeds: [
      {
        title: '认知科学视角的高效学习：提取练习、间隔重复与费曼输出',
        summary: '对比被动重复阅读与主动重构输出，讲解如何真正将碎片信息内化为长期认知网络。',
      },
      {
        title: '构建个人第二大脑：主题阅读、卡片笔记与跨领域迁移思考',
        summary: '介绍如何围绕真实问题组织知识体系，让阅读与实践形成持续复利。',
      },
    ],
  },
]);

// ===== 第 2 轮：每个宏观大类下的 5 个细分领域（共 60 个细分星域，严格不与第 1 轮重复）=====
export const SUBDOMAINS_BY_PARENT = Object.freeze({
  'macro-science': [
    {
      id: 'sub-math-logic',
      parentId: 'macro-science',
      name: '数学与信息论',
      en: 'MATHEMATICS & ENTROPY',
      tag: '科学研究 · 细分',
      desc: '微积分直觉、线性代数几何、概率推断与香农信息熵。',
      seeds: [
        { title: '香农信息熵与交叉熵：度量不确定性与压缩极限的统一语言', summary: '从编码长度下界出发，揭示信息熵如何同时贯通通信工程、热力学与机器学习。' },
        { title: '贝叶斯推断思维：在证据不断更新的世界里校准信念概率', summary: '拆解先验、似然与后验更新的数学结构及其在科研推理与决策中的威力。' },
      ],
    },
    {
      id: 'sub-cs-theory',
      parentId: 'macro-science',
      name: '计算机科学理论',
      en: 'COMPUTER SCIENCE',
      tag: '科学研究 · 细分',
      desc: '计算复杂性、算法设计、形式语言与图灵可计算性边界。',
      seeds: [
        { title: 'P vs NP 与计算复杂性阶梯：为什么有些问题验证容易却求解极难', summary: '梳理多项式时间归约、NP 完全问题与近似算法在现实计算中的深远意义。' },
        { title: '图论与动态规划的思维本质：把指数级搜索压缩为状态转移', summary: '讲解最优子结构、重叠子问题与最短路径/网络流建模的核心抽象方法。' },
      ],
    },
    {
      id: 'sub-quantum-physics',
      parentId: 'macro-science',
      name: '理论物理与量子',
      en: 'QUANTUM & PHYSICS',
      tag: '科学研究 · 细分',
      desc: '量子纠缠、相对论时空、凝聚态物理与量子计算原理。',
      seeds: [
        { title: '贝尔不等式与量子纠缠：为何无法用局域隐变量解释微观世界', summary: '解析 EPR 悖论到实验验证的脉络，厘清量子非局域性与因果律的真实关系。' },
        { title: '广义相对论与时空弯曲：引力为何不是传统意义上的超距力', summary: '从等效原理出发直观理解测地线运动、引力透镜与引力波探测。' },
      ],
    },
    {
      id: 'sub-bio-genetics',
      parentId: 'macro-science',
      name: '生命科学与基因工程',
      en: 'BIOLOGY & GENETICS',
      tag: '科学研究 · 细分',
      desc: 'CRISPR 基因编辑、合成生物学、蛋白质折叠与细胞衰老。',
      seeds: [
        { title: 'CRISPR 与碱基编辑：精准改写生命编码的分子手术刀原理', summary: '解析向导 RNA 靶向机制、脱靶控制及基因疗法在遗传病领域的突破。' },
        { title: 'AI 蛋白质结构预测与从头设计：解码分子机器的三维折叠密码', summary: '介绍 AlphaFold 之后的生成式蛋白设计如何加速新药研发与合成生物制造。' },
      ],
    },
    {
      id: 'sub-astrophysics',
      parentId: 'macro-science',
      name: '宇宙学与天体物理',
      en: 'ASTROPHYSICS',
      tag: '科学研究 · 细分',
      desc: '黑洞吸积盘、恒星演化、系外行星与深空望远镜观测。',
      seeds: [
        { title: '恒星一生的命运分岔：白矮星、中子星与黑洞的质量阈值', summary: '从核聚变平衡到电子简并压与中子简并压，讲述宇宙重元素的诞生史诗。' },
        { title: '韦伯太空望远镜的红外之眼：如何观测早期宇宙第一代星系', summary: '解释宇宙学红移、拉格朗日 L2 点观测与系外行星大气光谱分析原理。' },
      ],
    },
  ],
  'macro-dev': [
    {
      id: 'sub-ai-llm',
      parentId: 'macro-dev',
      name: '大模型与 AI 工程',
      en: 'AI & LLM ENGINEERING',
      tag: '软件开发 · 细分',
      desc: 'Transformer 架构、Agent 编排、RAG 检索增强与推理优化。',
      seeds: [
        { title: '大语言模型推理加速实战：KV Cache、PagedAttention 与量化部署', summary: '拆解大模型自回归生成的显存带宽瓶颈及工程级高吞吐部署方案。' },
        { title: 'AI Agent 工具调用与规划架构：从单轮对话走向自主任务执行', summary: '探讨记忆管理、函数调用协议、反思循环与多智能体协同的工程实践。' },
      ],
    },
    {
      id: 'sub-backend-dist',
      parentId: 'macro-dev',
      name: '后端架构与分布式',
      en: 'DISTRIBUTED SYSTEMS',
      tag: '软件开发 · 细分',
      desc: '分布式共识、数据库存储引擎、高并发微服务与消息队列。',
      seeds: [
        { title: '分布式一致性算法 Raft 深度拆解：选主、日志复制与安全性保证', summary: '通过任期机制与多数派提交规则，剖析集群在分区故障下如何防止脑裂。' },
        { title: 'LSM-Tree 与 B+Tree 存储引擎权衡：读写放大与事务隔离实现', summary: '对比主流关系型与 KV 数据库底层索引结构及 MVCC 并发控制原理。' },
      ],
    },
    {
      id: 'sub-frontend-ux',
      parentId: 'macro-dev',
      name: '前端与图形交互',
      en: 'FRONTEND & WEBGL',
      tag: '软件开发 · 细分',
      desc: '现代 Web 渲染管线、WebGL/Three.js、响应式设计与前端工程化。',
      seeds: [
        { title: '浏览器渲染管线与 60fps 交互优化：重排、合成层与主线程调度', summary: '深入剖析 DOM 变更、动画合成与异步任务切分如何消除复杂页面的交互卡顿。' },
        { title: 'WebGL 着色器与实时三维可视化：在浏览器里构建沉浸式空间界面', summary: '介绍顶点/片元着色器、粒子系统与后处理管线在 Web 端的性能调优技巧。' },
      ],
    },
    {
      id: 'sub-os-systems',
      parentId: 'macro-dev',
      name: '操作系统与底层编程',
      en: 'OS & SYSTEMS',
      tag: '软件开发 · 细分',
      desc: 'Linux 内核调度、虚拟内存、Rust/C++ 内存模型与网络协议栈。',
      seeds: [
        { title: '虚拟内存与页表机制：操作系统如何让每个进程以为独占全部内存', summary: '串联 TLB 缓存、缺页中断与写时复制技术，打通软硬件协同的底层认知。' },
        { title: 'Rust 所有权与无数据竞争并发：编译期内存安全的设计哲学', summary: '解析借用检查器、生命周期标注与零成本抽象如何重塑系统级编程体验。' },
      ],
    },
    {
      id: 'sub-cybersecurity',
      parentId: 'macro-dev',
      name: '密码学与网络安全',
      en: 'CRYPTO & SECURITY',
      tag: '软件开发 · 细分',
      desc: '零知识证明、TLS 握手、漏洞攻防与零信任安全架构。',
      seeds: [
        { title: '零知识证明（zk-SNARK）直觉入门：不泄露秘密如何自证清白', summary: '从多项式承诺与算术电路出发，理解隐私保护与可验证计算的密码学基石。' },
        { title: '现代 Web 安全纵深防御：从 XSS/CSRF 拦截到零信任身份认证', summary: '总结同源策略、CSP、OAuth 2.0 状态校验与密钥隔离的实战防线。' },
      ],
    },
  ],
  'macro-econ': [
    {
      id: 'sub-macro-policy',
      parentId: 'macro-econ',
      name: '宏观经济与货币政策',
      en: 'MACROECONOMICS',
      tag: '经济金融 · 细分',
      desc: '美联储利率周期、财政刺激、汇率波动与大宗商品定价。',
      seeds: [
        { title: '央行如何通过公开市场操作与利率走廊调控全社会流动性', summary: '拆解基础货币、信用派生与实际利率对实体投资和资产价格的传导路径。' },
        { title: '全球通胀与通缩周期的历次样本：政策两难与居民资产应对', summary: '复盘不同历史阶段的物价周期特征，理解供给冲击与需求不足的本质差异。' },
      ],
    },
    {
      id: 'sub-invest-asset',
      parentId: 'macro-econ',
      name: '投资理财与资产配置',
      en: 'INVESTMENT & ASSETS',
      tag: '经济金融 · 细分',
      desc: '指数基金、估值体系、全天候组合与个人现金流安全垫。',
      seeds: [
        { title: '全天候资产配置核心逻辑：股债金商品在不同经济象限的互补性', summary: '讲解风险平价思想、低相关性资产搭配与定期再平衡带来的风险收益比提升。' },
        { title: '读懂企业财报的三张表：自由现金流为何比账面利润更诚实', summary: '结合毛利率、ROE 与经营现金流净额，建立识别优质公司的基本面框架。' },
      ],
    },
    {
      id: 'sub-game-theory',
      parentId: 'macro-econ',
      name: '博弈论与行为金融',
      en: 'GAME THEORY',
      tag: '经济金融 · 细分',
      desc: '纳什均衡、机制设计、前景理论与市场情绪非理性波动。',
      seeds: [
        { title: '机制设计与激励相容：如何用规则让自利个体走向整体最优', summary: '从维克里拍卖与囚徒困境演化出发，看懂现实定价、平台治理与合同设计。' },
        { title: '损失厌恶与羊群效应：行为金融学如何解释市场泡沫与恐慌抛售', summary: '结合卡尼曼前景理论剖析投资者常见心理误区及纪律化决策工具。' },
      ],
    },
    {
      id: 'sub-global-trade',
      parentId: 'macro-econ',
      name: '国际贸易与产业周期',
      en: 'GLOBAL TRADE',
      tag: '经济金融 · 细分',
      desc: '比较优势、供应链重构、出海商业与制造业产业升级。',
      seeds: [
        { title: '全球供应链重组下的比较优势：制造出海与品牌本地化规律', summary: '剖析关税政策、工程师红利与区域市场格局变化对产业迁移的深层驱动。' },
        { title: '资本开支周期与行业洗牌：为什么热门赛道总是先过剩再出清', summary: '用蛛网模型与产能利用率指标读懂光伏、芯片与消费品行业的周期律动。' },
      ],
    },
    {
      id: 'sub-fintech',
      parentId: 'macro-econ',
      name: '量化思维与金融科技',
      en: 'QUANT & FINTECH',
      tag: '经济金融 · 细分',
      desc: '因子投资、概率期望、风控模型与现代支付清算基础设施。',
      seeds: [
        { title: '凯利公式与仓位管理：为什么高胜率策略也可能因重仓归零', summary: '用数学期望与对数效用解析风险控制的核心，理解复利增长的生存第一原则。' },
        { title: '多因子模型与统计套利直觉：数据如何捕捉市场微观结构规律', summary: '介绍动量、价值、低波动等经典因子的经济学解释与过拟合防范。' },
      ],
    },
  ],
  'macro-life': [
    {
      id: 'sub-food-cooking',
      parentId: 'macro-life',
      name: '美食烹饪与风味科学',
      en: 'CULINARY SCIENCE',
      tag: '生活美学 · 细分',
      desc: '美拉德反应、火候控制、地方风味体系与家庭厨房升级。',
      seeds: [
        { title: '家庭烹饪的底层物理化学：美拉德反应、焦糖化与蛋白质变性', summary: '跳出死记菜谱，用温度控制、水分管理与酸碱平衡掌握百搭美味法则。' },
        { title: '香料搭配与风味地图：中餐复合调味与发酵食物的鲜味密码', summary: '解析氨基酸、核苷酸协同增鲜原理及各地饮食文化的地理成因。' },
      ],
    },
    {
      id: 'sub-home-design',
      parentId: 'macro-life',
      name: '居家空间与收纳美学',
      en: 'INTERIOR & LIVING',
      tag: '生活美学 · 细分',
      desc: '照明色温、动线规划、极简断舍离与高舒适度居住改造。',
      seeds: [
        { title: '决定居住幸福感的隐形细节：无主灯层次照明与人体工学尺度', summary: '从显色指数、眩光控制到台面高度，用理性设计打造久住不累的理想居家空间。' },
        { title: '反常识收纳原则：按使用频次与取放半径设计的零维持秩序', summary: '剖析为什么大多数整理三天就乱，以及顺应人性的动线收纳系统如何建立。' },
      ],
    },
    {
      id: 'sub-travel-city',
      parentId: 'macro-life',
      name: '深度旅行与城市漫步',
      en: 'TRAVEL & CITYWALK',
      tag: '生活美学 · 细分',
      desc: '小众路线规划、人文地理体验、户外徒步与旅途摄影。',
      seeds: [
        { title: '超越打卡式旅游：如何用历史地理与在地饮食读懂一座陌生城市', summary: '分享博物馆动线、老街区观察与自然风光季相选择的深度旅行方法论。' },
        { title: '轻量化户外徒步入门：装备三层穿衣法与路线安全评估', summary: '系统介绍徒步体能分配、气象预判与实用轻量化装备选购逻辑。' },
      ],
    },
    {
      id: 'sub-digital-life',
      parentId: 'macro-life',
      name: '数码装备与效率生活',
      en: 'DIGITAL LIFESTYLE',
      tag: '生活美学 · 细分',
      desc: '桌面工作台搭建、自动化工作流、信息降噪与个人数字工具。',
      seeds: [
        { title: '数字极简主义：如何夺回注意力并搭建低干扰的个人工作流', summary: '从通知分级、信息源精选到自动化快捷指令，减少信息过载带来的精神耗散。' },
        { title: '高效率桌面与外设人体工学：护眼显示、声学环境与输入体验', summary: '结合长期伏案场景解析显示器色彩、座椅支撑与键鼠布局的科学选择。' },
      ],
    },
    {
      id: 'sub-coffee-tea',
      parentId: 'macro-life',
      name: '咖啡茶饮与风物志',
      en: 'COFFEE & TEA',
      tag: '生活美学 · 细分',
      desc: '手冲萃取变量、六大茶类工艺、风味轮品鉴与慢生活仪式。',
      seeds: [
        { title: '手冲咖啡萃取科学：研磨度、水温、粉水比与风味平衡三角', summary: '用萃取率与浓度模型解释酸苦涩成因，快速稳定冲出干净明亮的日常好咖啡。' },
        { title: '中国六大茶类风味图谱：发酵程度如何改变茶叶香气与茶汤体感', summary: '系统区分绿白黄青红黑茶的制作工艺、核心产区特点与科学冲泡水温。' },
      ],
    },
  ],
  'macro-humanities': [
    {
      id: 'sub-world-history',
      parentId: 'macro-humanities',
      name: '世界史与文明演进',
      en: 'WORLD HISTORY',
      tag: '人文历史 · 细分',
      desc: '丝路贸易、大航海时代、工业革命与全球史比较视野。',
      seeds: [
        { title: '大分流之谜：工业革命为何率先发生在 18 世纪的西欧？', summary: '综合煤炭地理、高工资经济、专利制度与科学共同体等多维度因素剖析历史转折。' },
        { title: '丝绸之路与海洋贸易网：商品、白银与思想如何连接古代欧亚大陆', summary: '从全球史视角重新审视跨文明交流对农业作物、货币体系与帝国兴衰的深远影响。' },
      ],
    },
    {
      id: 'sub-china-history',
      parentId: 'macro-humanities',
      name: '中国史与制度变迁',
      en: 'CHINESE HISTORY',
      tag: '人文历史 · 细分',
      desc: '郡县财政、科举士族、宋明商业社会与近代转型脉络。',
      seeds: [
        { title: '中国古代财政与治理逻辑：从两税法到一条鞭法的制度演进', summary: '透过税制改革、央地博弈与基层自治，理解传统帝国治理的核心张力。' },
        { title: '唐宋变革与市民社会兴起：印刷术、货币与都市文化繁荣', summary: '考察科举普及、坊市制度瓦解如何催生高度活跃的商业与文化黄金时代。' },
      ],
    },
    {
      id: 'sub-philosophy',
      parentId: 'macro-humanities',
      name: '哲学与逻辑思辨',
      en: 'PHILOSOPHY & LOGIC',
      tag: '人文历史 · 细分',
      desc: '认识论、存在主义、伦理困境、形式逻辑与批判性思维。',
      seeds: [
        { title: '休谟问题与归纳法的边界：经验规律为何不能 100% 保证未来', summary: '探讨因果信念的哲学根基及波普尔证伪主义对现代科学思维的启发。' },
        { title: '存在主义与意义建构：在祛魅的现代世界如何确立自我选择', summary: '从萨特、加缪到斯多葛学派，思考自由、责任与内心秩序的实践智慧。' },
      ],
    },
    {
      id: 'sub-literature',
      parentId: 'macro-humanities',
      name: '文学叙事与经典细读',
      en: 'LITERATURE & NARRATIVE',
      tag: '人文历史 · 细分',
      desc: '叙事视角、科幻世界观、诗歌意象与跨文化文学比较。',
      seeds: [
        { title: '不可靠叙述者与复调小说：伟大文学如何制造多维人性张力', summary: '拆解经典长篇的视角转换、留白结构与象征隐喻，提升深度文本鉴赏力。' },
        { title: '硬科幻与社会科幻的思想实验：虚构未来如何映照当下困境', summary: '回顾阿西莫夫、勒古恩与刘慈欣作品中的技术伦理与文明尺度思考。' },
      ],
    },
    {
      id: 'sub-eastern-classics',
      parentId: 'macro-humanities',
      name: '东方思想与古典典籍',
      en: 'EASTERN THOUGHT',
      tag: '人文历史 · 细分',
      desc: '先秦诸子、宋明理学、阳明心学与古典诗词美学。',
      seeds: [
        { title: '王阳明知行合一与致良知：东方心学对现代焦虑的精神回应', summary: '结合历史语境解读心学如何打破知而不行的内耗，在日常事上磨练心性。' },
        { title: '道家自然观与系统直觉：无为而治背后的复杂适应系统智慧', summary: '重新审视《道德经》《庄子》中顺势而为、反者道之动的现代管理与哲学价值。' },
      ],
    },
  ],
  'macro-society': [
    {
      id: 'sub-cog-psych',
      parentId: 'macro-society',
      name: '认知心理学与元认知',
      en: 'COGNITIVE PSYCHOLOGY',
      tag: '社会心理 · 细分',
      desc: '双系统决策、记忆重构、注意力机制与认知偏差矫正。',
      seeds: [
        { title: '快思考与慢思考：人类大脑为何天生依赖启发式直觉与偏差', summary: '拆解锚定效应、可得性偏误与确认偏误，并提供日常重要决策的纠偏清单。' },
        { title: '元认知监控能力：跳出来审视自己思维过程的高阶心智技能', summary: '解释达克效应与自我觉察训练如何显著提高复杂问题解决与情绪管理水平。' },
      ],
    },
    {
      id: 'sub-sociology',
      parentId: 'macro-society',
      name: '社会学与代际观察',
      en: 'SOCIOLOGY',
      tag: '社会心理 · 细分',
      desc: '社会流动、城市化转型、消费符号与现代个体化浪潮。',
      seeds: [
        { title: '社会学想象力：把个人焦虑放回时代结构中重新看见出口', summary: '借助米尔斯与布尔迪厄的文化资本理论，理解教育竞争与阶层流动的深层动力。' },
        { title: '弱关系的力量与都市原子化：现代人如何重建真实社群连接', summary: '剖析社交网络中的信息桥接价值以及线下“第三空间”对心理归属的意义。' },
      ],
    },
    {
      id: 'sub-comm-media',
      parentId: 'macro-society',
      name: '传播学与媒介素养',
      en: 'MEDIA & COMMUNICATION',
      tag: '社会心理 · 细分',
      desc: '议程设置、叙事框架、算法推荐机制与反操纵信息辨别。',
      seeds: [
        { title: '媒介即讯息：从印刷术到短视频如何重塑人类公共讨论形态', summary: '结合麦克卢汉与波兹曼视角，反思碎片化媒介对深度思考与情绪动员的影响。' },
        { title: '事实核查与信息溯源实战：在 AI 生成内容时代辨别真伪', summary: '提供交叉验证信源、识别统计口径陷阱与拆穿情绪标题党的实用方法。' },
      ],
    },
    {
      id: 'sub-relationship',
      parentId: 'macro-society',
      name: '人际心理与亲密关系',
      en: 'RELATIONSHIPS',
      tag: '社会心理 · 细分',
      desc: '依恋类型、非暴力沟通、边界感建立与冲突修复机制。',
      seeds: [
        { title: '成人依恋理论与关系模式：焦虑型与回避型为何容易相互吸引', summary: '从发展心理学视角理解亲密关系中的安全基地构建与情绪调节互动。' },
        { title: '高情商沟通的本质：区分客观事实、内在感受与明确请求', summary: '解析非暴力沟通与健康心理边界如何化解职场与家庭中的防御式争吵。' },
      ],
    },
    {
      id: 'sub-law-ethics',
      parentId: 'macro-society',
      name: '法学思维与科技伦理',
      en: 'LAW & TECH ETHICS',
      tag: '社会心理 · 细分',
      desc: '程序正义、隐私数据权、AI 版权治理与现代契约精神。',
      seeds: [
        { title: '程序正义与举证责任：法律思维如何超越情绪化个案评判', summary: '剖析无罪推定、利益衡量与规则可预期性在现代法治社会中的基石作用。' },
        { title: '生成式 AI 时代的版权与数据隐私：技术狂飙下的治理边界', summary: '探讨训练数据合规、深度伪造防线与算法问责制度的全球演进趋势。' },
      ],
    },
  ],
  'macro-business': [
    {
      id: 'sub-product-growth',
      parentId: 'macro-business',
      name: '产品设计与用户增长',
      en: 'PRODUCT & GROWTH',
      tag: '商业职场 · 细分',
      desc: '需求洞察、增长飞轮、A/B 实验与留存体系搭建。',
      seeds: [
        { title: '找到真正的 Product-Market Fit：如何区分伪需求与高频刚需', summary: '通过留存曲线、用户访谈与最小可行性实验验证产品核心价值假设。' },
        { title: '数据驱动产品迭代：北极星指标与避免指标异化的产品权衡', summary: '拆解转化漏斗、Aha 时刻定位及长期用户体验与短期变现的平衡之道。' },
      ],
    },
    {
      id: 'sub-strategy-org',
      parentId: 'macro-business',
      name: '企业战略与组织管理',
      en: 'STRATEGY & ORG',
      tag: '商业职场 · 细分',
      desc: '竞争战略、创新者窘境、团队激励与跨部门协同治理。',
      seeds: [
        { title: '创新者的窘境：为什么行业巨头总在范式转移时错失新曲线', summary: '分析存量利润锁定、组织惯性与颠覆式低端切入如何改写商业竞争格局。' },
        { title: '高绩效团队的底层密码：心理安全感、清晰目标与权责对等', summary: '总结 OKR 落地误区、有效反馈机制与激发内驱力的现代管理实践。' },
      ],
    },
    {
      id: 'sub-startup-indie',
      parentId: 'macro-business',
      name: '独立开发与精益创业',
      en: 'INDIE & STARTUP',
      tag: '商业职场 · 细分',
      desc: '一人公司、SaaS 定价、冷启动获客与小团队高杠杆变现。',
      seeds: [
        { title: 'AI 时代的一人公司与微创业：用极低边际成本验证全球细分市场', summary: '梳理独立产品从痛点挖掘、快速上线、内容营销到订阅制变现的完整闭环。' },
        { title: '创业复盘最常见的五个生死坑：现金流、合伙人分工与过早扩张', summary: '总结真实早期团队在节奏把控与商业验证中的高代价教训。' },
      ],
    },
    {
      id: 'sub-career-adv',
      parentId: 'macro-business',
      name: '职业规划与个人品牌',
      en: 'CAREER & BRAND',
      tag: '商业职场 · 细分',
      desc: '跨界转型、能力组合、谈判议价与公开表达影响力。',
      seeds: [
        { title: 'T 型与 π 型人才竞争力：如何打造难以被替代的跨界技能组合', summary: '分析单一技能贬值风险，规划“核心专业深度 + 跨领域杠杆”的职业护城河。' },
        { title: '公开写作与结构化表达：放大个人专业信用与机会密度的复利器', summary: '讲解如何通过高质量输出沉淀行业口碑、链接同频伙伴与拓展职业选项。' },
      ],
    },
    {
      id: 'sub-brand-marketing',
      parentId: 'macro-business',
      name: '消费洞察与品牌营销',
      en: 'CONSUMER & BRAND',
      tag: '商业职场 · 细分',
      desc: '心智定位、内容种草、定价心理学与新消费品牌复盘。',
      seeds: [
        { title: '品牌溢价的本质：降低选择成本与提供情绪/身份认同价值', summary: '拆解经典消费品牌如何在同质化供给中建立清晰心智占位与复购忠诚度。' },
        { title: '内容时代的好故事如何驱动转化：痛点共鸣与真实信任资产', summary: '分析短视频与社区口碑传播逻辑，区分流量短期爆发与品牌长期沉淀。' },
      ],
    },
  ],
  'macro-art': [
    {
      id: 'sub-cinema-lang',
      parentId: 'macro-art',
      name: '电影语言与视听艺术',
      en: 'CINEMA & FILM',
      tag: '艺术影视 · 细分',
      desc: '蒙太奇剪辑、调度构图、剧本结构与类型片演化史。',
      seeds: [
        { title: '库里肖夫效应与蒙太奇：剪辑如何凭空创造出画面之外的情绪', summary: '通过经典影史段落拆解镜头衔接、景别变化与声音设计构成的视听语法。' },
        { title: '三幕剧与非线性叙事：优秀剧作如何掌控悬念与人物弧光', summary: '分析冲突升级、动机铺垫与视点设计怎样让观众与角色产生强烈共情。' },
      ],
    },
    {
      id: 'sub-music-acoustics',
      parentId: 'macro-art',
      name: '音乐声学与作曲理论',
      en: 'MUSIC & ACOUSTICS',
      tag: '艺术影视 · 细分',
      desc: '十二平均律、和声色彩、电影配乐心理与电子合成声景。',
      seeds: [
        { title: '为什么某些和弦听起来忧伤而另一些充满希望？泛音列与协和度', summary: '从声波频率整数比出发，揭开大小三和弦、离调张力与情绪共振的物理奥秘。' },
        { title: '电影配乐如何隐形操纵观众心跳：主导动机与节奏留白技巧', summary: '剖析配乐大师怎样用音色织体、低频铺底与沉默瞬间放大叙事冲击力。' },
      ],
    },
    {
      id: 'sub-visual-design',
      parentId: 'macro-art',
      name: '平面交互与工业设计',
      en: 'VISUAL & DESIGN',
      tag: '艺术影视 · 细分',
      desc: '字体排印、网格系统、包豪斯精神与人机界面美学。',
      seeds: [
        { title: '网格系统与负空间：瑞士平面设计为何至今统治现代数字界面', summary: '解析视觉层级、对齐秩序、字重对比与留白呼吸感背后的可读性科学。' },
        { title: '迪特·拉姆斯“好设计十原则”：极简工业设计的永恒生命力', summary: '回顾从博朗到苹果的经典硬件设计谱系，理解“少即是多”的功能主义美学。' },
      ],
    },
    {
      id: 'sub-architecture',
      parentId: 'macro-art',
      name: '建筑空间与城市美学',
      en: 'ARCHITECTURE',
      tag: '艺术影视 · 细分',
      desc: '结构力学美学、光影空间、古典建筑谱系与宜居城市设计。',
      seeds: [
        { title: '空间如何塑造人的情绪？安藤忠雄的光影混凝土与尺度语言', summary: '探讨建筑动线、自然采光、材质肌理与比例韵律带来的身体空间体验。' },
        { title: '大城市的死与生：街道活力、混合功能与步行友好社区', summary: '从简·雅各布斯的经典洞察出发，审视现代都市规划如何平衡效率与人情味。' },
      ],
    },
    {
      id: 'sub-art-history',
      parentId: 'macro-art',
      name: '美术史与当代视觉',
      en: 'ART HISTORY',
      tag: '艺术影视 · 细分',
      desc: '文艺复兴透视、印象派光色、现代抽象主义与数字艺术。',
      seeds: [
        { title: '从古典写实到印象派与抽象：画布如何一步步解放色彩与主观视角', summary: '串起透视法发明、管装颜料普及与观念艺术转向背后的技术与思想动因。' },
        { title: '宋代美学为何令当代设计师着迷？留白、克制与自然雅致', summary: '赏析宋画山水构图、汝窑釉色与器物比例中高度凝练的东方极简审美。' },
      ],
    },
  ],
  'macro-game': [
    {
      id: 'sub-game-design',
      parentId: 'macro-game',
      name: '游戏机制与关卡设计',
      en: 'GAME & LEVEL DESIGN',
      tag: '游戏与交互 · 细分',
      desc: '引导动线、箱庭结构、数值平衡与系统涌现玩法设计。',
      seeds: [
        { title: '无 UI 引导的艺术：顶级关卡如何用光线、地标和构图悄悄指引玩家', summary: '拆解魂系与任系经典地图的视线吸引、捷径回环与风险回报设计法则。' },
        { title: '开放世界如何避免“罐头化”？化学引擎与规则涌现的启示', summary: '对比任务清单式填充与底层交互规则叠加带来的自由探索惊喜感。' },
      ],
    },
    {
      id: 'sub-game-engine',
      parentId: 'macro-game',
      name: '游戏引擎与实时渲染',
      en: 'GAME ENGINE & GFX',
      tag: '游戏与交互 · 细分',
      desc: 'PBR 物理材质、光线追踪、ECS 架构与物理碰撞仿真。',
      seeds: [
        { title: '实时光线追踪与全局光照（GI）：游戏画面如何迈向电影级光影', summary: '讲解光线弹射、降噪滤波、BVH 加速结构与虚拟几何体 Nanite 的核心原理。' },
        { title: 'ECS 实体组件系统：大型游戏如何用数据导向设计榨干 CPU 缓存', summary: '对比传统面向对象继承与紧凑内存布局在万级实体模拟中的性能差距。' },
      ],
    },
    {
      id: 'sub-game-narrative',
      parentId: 'macro-game',
      name: '互动叙事与世界观',
      en: 'INTERACTIVE NARRATIVE',
      tag: '游戏与交互 · 细分',
      desc: '分支剧情、碎片化叙事、角色塑造与赛博朋克/奇幻设定集。',
      seeds: [
        { title: '叙事失调与机制隐喻：当游戏规则本身成为讲故事的最强媒介', summary: '分析优秀独立与 3A 作品如何让玩家的操作选择直接承载情感与主题重量。' },
        { title: '构建可信的架空世界观：生态、历史断层与细节自洽法则', summary: '拆解顶级科幻与奇幻设定的“冰山理论”，如何用克制的线索激发无限想象。' },
      ],
    },
    {
      id: 'sub-indie-game',
      parentId: 'macro-game',
      name: '独立游戏开发与创意',
      en: 'INDIE GAME DEV',
      tag: '游戏与交互 · 细分',
      desc: '小团队原型验证、Roguelike 构筑、像素美术与发行复盘。',
      seeds: [
        { title: 'Roguelike 与牌组构筑为何极其上头？随机性、协同效应与决策密度', summary: '剖析词条联动、风险博弈与单局正反馈如何用精巧体量创造数百小时耐玩度。' },
        { title: '从 Game Jam 原型到 Steam 发售：小团队如何控制范围与打磨手感', summary: '分享打击感顿帧、相机微震、美术风格统一与玩家社区共创的实战经验。' },
      ],
    },
    {
      id: 'sub-esports-board',
      parentId: 'macro-game',
      name: '竞技博弈与桌游策略',
      en: 'STRATEGY & ESPORTS',
      tag: '游戏与交互 · 细分',
      desc: '不完全信息博弈、资源运营、版本平衡与德式桌游机制。',
      seeds: [
        { title: '竞技游戏里的宏观运营与微观博弈：视野、节奏与经济差转换', summary: '以经典 MOBA/RTS/FPS 为例拆解信息不对称下的战略决策与团队配合。' },
        { title: '现代桌游机制进化史：工人放置、引擎构筑与区控博弈之美', summary: '探讨精炼物理配件如何承载极高策略深度并促成面对面的社交心流。' },
      ],
    },
  ],
  'macro-health': [
    {
      id: 'sub-fitness-sport',
      parentId: 'macro-health',
      name: '运动生理与力量训练',
      en: 'EXERCISE SCIENCE',
      tag: '医学健康 · 细分',
      desc: '渐进超负荷、有氧区间、柔韧康复与科学减脂增肌原理。',
      seeds: [
        { title: 'Zone 2 有氧与最大摄氧量（VO2 Max）：最被低估的长寿指标', summary: '从线粒体密度与乳酸阈值出发，讲解科学心率分区训练如何系统提升心肺耐力。' },
        { title: '抗阻训练的生物力学基础：渐进超负荷、动作标准与关节保护', summary: '系统梳理肌肥大机制、蛋白质合成窗口与久坐人群的肩颈腰背康复训练。' },
      ],
    },
    {
      id: 'sub-sleep-circadian',
      parentId: 'macro-health',
      name: '睡眠科学与昼夜节律',
      en: 'SLEEP & CIRCADIAN',
      tag: '医学健康 · 细分',
      desc: '深度睡眠、褪黑素分泌、腺苷清除与精力节律管理。',
      seeds: [
        { title: '深度睡眠与 REM 快速眼动期：大脑如何在夜间巩固记忆与清理代谢废物', summary: '解析类淋巴系统夜间排毒、光照校准生物钟及咖啡因半衰期对睡眠结构的真实影响。' },
        { title: '失眠认知行为疗法（CBT-I）：比安眠药更治本的科学助眠框架', summary: '讲解睡眠限制、刺激控制与打破“睡前焦虑循环”的循证干预步骤。' },
      ],
    },
    {
      id: 'sub-nutrition',
      parentId: 'macro-health',
      name: '营养代谢与肠道菌群',
      en: 'NUTRITION & METABOLISM',
      tag: '医学健康 · 细分',
      desc: '血糖平稳、膳食纤维、微量营养素与肠脑轴微生态。',
      seeds: [
        { title: '血糖波动与餐后犯困：GI/GL 指数、进食顺序与胰岛素敏感性', summary: '解析先菜肉后主食、复合碳水与抗性淀粉如何稳定全天能量输出。' },
        { title: '肠道微生物与肠脑轴：数万亿共生菌如何影响免疫与情绪状态', summary: '介绍益生元、发酵食品与多样化膳食纤维对肠道屏障健康的最新研究证据。' },
      ],
    },
    {
      id: 'sub-mental-wellness',
      parentId: 'macro-health',
      name: '神经科学与心理调适',
      en: 'MENTAL WELLNESS',
      tag: '医学健康 · 细分',
      desc: '多巴胺回路、正念减压、情绪识别与防职业倦怠策略。',
      seeds: [
        { title: '多巴胺的真相：它不是快乐分子，而是驱动期待与成瘾的预测误差信号', summary: '从神经回路角度看懂短视频上瘾与拖延症机制，重建健康的慢回报动力系统。' },
        { title: '应对焦虑与精力耗竭的神经科学工具：呼吸节律、运动与认知重评', summary: '解析迷走神经调节与生理叹息法如何在数分钟内降低交感神经过度唤醒。' },
      ],
    },
    {
      id: 'sub-clinical-med',
      parentId: 'macro-health',
      name: '现代医学与前沿诊疗',
      en: 'MODERN MEDICINE',
      tag: '医学健康 · 细分',
      desc: '体检指标解读、肿瘤免疫治疗、疫苗原理与精准医疗进展。',
      seeds: [
        { title: '看懂常规体检报告的关键指标：血脂、肝肾功能与甲状腺结节分级', summary: '用临床指南视角区分需密切随访的风险信号与无需过度恐慌的良性变异。' },
        { title: 'CAR-T 细胞治疗与 mRNA 技术平台：现代医学如何精准靶向疑难疾病', summary: '梳理免疫检查点抑制剂与核酸药物从实验室走向临床的里程碑突破。' },
      ],
    },
  ],
  'macro-hardware': [
    {
      id: 'sub-chip-semi',
      parentId: 'macro-hardware',
      name: '芯片设计与半导体',
      en: 'SEMICONDUCTORS',
      tag: '硬核制造 · 细分',
      desc: 'EUV 光刻、先进封装 Chiplet、GPU 架构与 RISC-V 生态。',
      seeds: [
        { title: '先进制程逼近物理极限后，Chiplet 芯粒与 3D 堆叠如何延续算力增长', summary: '解析 CoWoS 封装、HBM 高带宽内存与互连总线在 AI 芯片时代的核心地位。' },
        { title: '一粒沙子如何变成百亿晶体管芯片？光刻、刻蚀与良率控制全流程', summary: '直观科普极紫外光刻机光学系统与半导体制造中纳米级精度的工程奇迹。' },
      ],
    },
    {
      id: 'sub-robotics',
      parentId: 'macro-hardware',
      name: '机器人与具身智能',
      en: 'EMBODIED ROBOTICS',
      tag: '硬核制造 · 细分',
      desc: 'VLA 动作模型、灵巧手、伺服关节与 Sim2Real 仿真迁移。',
      seeds: [
        { title: 'VLA 视觉语言动作模型：通用机器人如何把语义指令转化为连续力控', summary: '解析多模态模型结合扩散策略的控制范式及真机遥操作数据采集瓶颈。' },
        { title: '人形机器人的机电挑战：行星滚柱丝杠、力矩传感与高动态平衡', summary: '拆解关节模组功率密度、热管理与全身动力学控制在复杂地形行走中的难点。' },
      ],
    },
    {
      id: 'sub-aerospace',
      parentId: 'macro-hardware',
      name: '航空航天与深空探测',
      en: 'AEROSPACE',
      tag: '硬核制造 · 细分',
      desc: '可回收火箭、轨道力学、低轨卫星互联网与深空推进。',
      seeds: [
        { title: '火箭垂直回收为何彻底改写航天经济学？栅格舵、节流变推与复用成本', summary: '拆解全流量分级燃烧发动机与再入姿态控制如何将入轨成本拉低一个数量级。' },
        { title: '霍曼转移轨道与引力弹弓：深空探测器如何用最少燃料飞向太阳系边缘', summary: '用直观的轨道能量守恒原理解读星际航行窗口与借力加速的精妙力学。' },
      ],
    },
    {
      id: 'sub-ev-energy',
      parentId: 'macro-hardware',
      name: '新能源与固态电池',
      en: 'NEW ENERGY & EV',
      tag: '硬核制造 · 细分',
      desc: '电化学储能、固态电解质、高压快充平台与可控核聚变。',
      seeds: [
        { title: '全固态电池的工程攻坚：硫化物/氧化物电解质界面阻抗与枝晶抑制', summary: '对比液态锂电、半固态与全固态路线的能量密度上限、安全性与量产节奏。' },
        { title: '托卡马克与高温超导磁体：可控核聚变迈向商用发电的关键瓶颈', summary: '解析等离子体约束稳定性、氚自持循环与紧凑型高场装置的最新进展。' },
      ],
    },
    {
      id: 'sub-materials',
      parentId: 'macro-hardware',
      name: '前沿材料与精密制造',
      en: 'ADVANCED MATERIALS',
      tag: '硬核制造 · 细分',
      desc: '超导材料、碳纤维复合材料、钙钛矿光伏与增材 3D 打印。',
      seeds: [
        { title: '一代材料一代装备：高温单晶叶片与碳纤维复合材料如何突破工业瓶颈', summary: '讲述微观晶界控制与各向异性铺层设计如何支撑航空发动机与轻量化结构。' },
        { title: '钙钛矿叠层光伏与金属 3D 打印：新工艺如何重构传统制造边界', summary: '介绍新型光电转换材料效率纪录及激光选区熔化在复杂内流道零件中的应用。' },
      ],
    },
  ],
  'macro-education': [
    {
      id: 'sub-learning-sci',
      parentId: 'macro-education',
      name: '高效学习与记忆科学',
      en: 'LEARNING SCIENCE',
      tag: '教育与成长 · 细分',
      desc: '间隔重复、主动回忆、刻意练习与跨学科概念迁移。',
      seeds: [
        { title: '为什么划重点和反复抄写效率极低？提取练习与合意困难效应', summary: '依据认知心理学实验设计高留存学习闭环，用测试效应加速知识固化。' },
        { title: '刻意练习的四个要件：清晰子目标、即时反馈与走出舒适区边缘', summary: '拆解各领域顶尖高手如何把笼统努力转化为可度量的心理表征升级。' },
      ],
    },
    {
      id: 'sub-pkm-writing',
      parentId: 'macro-education',
      name: '知识管理与深度写作',
      en: 'PKM & WRITING',
      tag: '教育与成长 · 细分',
      desc: '卡片盒笔记法、双链知识图谱、金字塔表达与主题研究。',
      seeds: [
        { title: '卢曼卡片盒笔记法精髓：为什么笔记的价值在于连接而非收藏', summary: '解析原子化笔记、用自己语言转述与跨主题链接如何让灵感自动涌现。' },
        { title: '写作是最高效的思考压缩算法：如何从混沌直觉写出清晰洞察', summary: '介绍读者视角、逻辑主线编排与删繁就简的实用非虚构写作方法。' },
      ],
    },
    {
      id: 'sub-critical-think',
      parentId: 'macro-education',
      name: '批判性思维与逻辑表达',
      en: 'CRITICAL THINKING',
      tag: '教育与成长 · 细分',
      desc: '论证拆解、谬误识别、第一性原理与高质量提问技巧。',
      seeds: [
        { title: '一眼识破常见逻辑谬误：滑坡论证、幸存者偏差与虚假二分法', summary: '通过真实舆论与职场讨论案例训练区分相关性与因果性的严密推理习惯。' },
        { title: '第一性原理思考法：剥离类比经验，回到最底层不可再分的事实', summary: '讲解如何用底层约束重构复杂难题，在惯性思维之外发现突破方案。' },
      ],
    },
    {
      id: 'sub-language-acq',
      parentId: 'macro-education',
      name: '外语习得与跨文化沟通',
      en: 'LANGUAGE LEARNING',
      tag: '教育与成长 · 细分',
      desc: '可理解输入、语块记忆、影子跟读与母语级阅读养成。',
      seeds: [
        { title: '克拉申可理解输入假说（i+1）：成人高效突破外语听说瓶颈的科学路径', summary: '结合海量窄域阅读、影子跟读与语境词汇积累告别“背了就忘”的哑巴外语。' },
        { title: '用外语直接获取一手知识：跨越信息差的高阶阅读策略', summary: '分享如何在专业文献、播客与技术文档中自然完成语言能力与领域认知双提升。' },
      ],
    },
    {
      id: 'sub-ai-learning',
      parentId: 'macro-education',
      name: 'AI 辅助学习与认知增强',
      en: 'AI-AUGMENTED LEARNING',
      tag: '教育与成长 · 细分',
      desc: '苏格拉底式 AI 导师、提示词工程与个人自适应学习流。',
      seeds: [
        { title: '把大模型变成你的苏格拉底私教：反问式对话如何加深概念理解', summary: '对比直接要答案与引导式追问的学习差异，分享构建个人 AI 陪学系统的技巧。' },
        { title: 'AI 时代还要学基础知识吗？构建用于检验与驾驭 AI 的心智模型', summary: '剖析为何只有具备扎实领域直觉的人才能提出好问题并识别模型幻觉。' },
      ],
    },
  ],
});

// 关联宏观大类邻接表：当第 1 轮只选了 1~2 个大类且离线无模型时，按语义相近补足至 12 个细分领域
const RELATED_MACRO_MAP = Object.freeze({
  'macro-science': ['macro-dev', 'macro-hardware', 'macro-education', 'macro-health'],
  'macro-dev': ['macro-science', 'macro-hardware', 'macro-business', 'macro-game'],
  'macro-econ': ['macro-business', 'macro-society', 'macro-humanities', 'macro-science'],
  'macro-life': ['macro-health', 'macro-art', 'macro-society', 'macro-education'],
  'macro-humanities': ['macro-society', 'macro-art', 'macro-econ', 'macro-education'],
  'macro-society': ['macro-humanities', 'macro-econ', 'macro-education', 'macro-health'],
  'macro-business': ['macro-econ', 'macro-dev', 'macro-society', 'macro-education'],
  'macro-art': ['macro-game', 'macro-humanities', 'macro-life', 'macro-dev'],
  'macro-game': ['macro-art', 'macro-dev', 'macro-humanities', 'macro-society'],
  'macro-health': ['macro-science', 'macro-life', 'macro-society', 'macro-education'],
  'macro-hardware': ['macro-science', 'macro-dev', 'macro-econ', 'macro-business'],
  'macro-education': ['macro-science', 'macro-society', 'macro-humanities', 'macro-dev'],
});

// ===== 第 3 轮：完全独立于前两轮的知乎热榜多元化搜索查询池（横跨 12 个截然不同的生活/文化/科技/社会赛道）=====
const ZHIHU_HOT_SEARCH_QUERIES = Object.freeze([
  { query: '知乎热榜 人工智能 科技', fallbackDomain: 'AI 与前沿科技热榜', en: 'TECH HOT LIST' },
  { query: '知乎热榜 经济 消费', fallbackDomain: '财经消费与民生热议', en: 'ECONOMY HOT LIST' },
  { query: '知乎热榜 电影 剧集 文化', fallbackDomain: '影视文艺与大众审美', en: 'CULTURE & FILM' },
  { query: '知乎热榜 社会 现象 城市', fallbackDomain: '当代社会与城市观察', en: 'SOCIETY PULSE' },
  { query: '知乎热榜 美食 旅行 生活', fallbackDomain: '美食风物与旅行方式', en: 'LIFESTYLE & FOOD' },
  { query: '知乎热榜 职场 心理 成长', fallbackDomain: '职场情绪与个人成长', en: 'WORK & MINDSET' },
  { query: '知乎热榜 游戏 动漫 电竞', fallbackDomain: '游戏动漫与互动娱乐', en: 'GAMING & ACG' },
  { query: '知乎热榜 科学 物理 航天', fallbackDomain: '科学探索与航天奇观', en: 'SCIENCE & SPACE' },
  { query: '知乎热榜 历史 人文 书籍', fallbackDomain: '历史趣闻与人文思辨', en: 'HISTORY & BOOKS' },
  { query: '知乎热榜 健康 运动 医学', fallbackDomain: '运动健康与医学科普', en: 'HEALTH & FITNESS' },
  { query: '知乎热榜 新能源 汽车 制造', fallbackDomain: '新能源车与硬核制造', en: 'AUTO & INDUSTRY' },
  { query: '知乎热榜 国际 教育 趋势', fallbackDomain: '全球热点与教育风向', en: 'GLOBAL & TREND' },
]);

const ZHIHU_HOT_FALLBACK_EXTRA = Object.freeze([
  {
    id: 'hot-extra-quantum-leap',
    name: '容错量子计算热议',
    en: 'FAULT-TOLERANT QUANTUM',
    tag: '知乎热议 · 前沿焦点',
    desc: '超导与中性原子逻辑比特纠错突破引发的算力边界大讨论。',
    seeds: [
      { title: '逻辑量子比特跨过纠错阈值意味着什么？距离实用量子计算还有多远', summary: '结合最新量子芯片纠错实验拆解物理比特规模、相干时间与密码安全影响。' },
    ],
  },
  {
    id: 'hot-extra-urban-rent',
    name: '城市宜居与新居住观',
    en: 'NEW URBAN LIVING',
    tag: '知乎热议 · 社会焦点',
    desc: '租售比、二线宜居城市迁移、远程办公与新一代居住选择。',
    seeds: [
      { title: '当居住回归使用价值：不同城市的公共服务、通勤半径与生活成本测算', summary: '从人口流向、产业结构与租售比变化探讨当代人重新定义安居与流动性的趋势。' },
    ],
  },
  {
    id: 'hot-extra-aigc-video',
    name: '视频大模型与内容革命',
    en: 'GENERATIVE VIDEO',
    tag: '知乎热议 · 创作前沿',
    desc: '世界模型、AI 短片制作与独立创作者的新视觉生产力。',
    seeds: [
      { title: '视频生成模型从炫技走向可控：物理一致性、分镜控制与影视工作流重塑', summary: '剖析多模态世界模型对广告、动画与独立电影制作门槛的颠覆性影响。' },
    ],
  },
  {
    id: 'hot-extra-aging-society',
    name: '老龄化与银发经济',
    en: 'SILVER ECONOMY',
    tag: '知乎热议 · 人口趋势',
    desc: '人口结构拐点、智慧养老、医疗照护与长期社会保障讨论。',
    seeds: [
      { title: '深度老龄化社会的新变量：养老金融、适老化改造与照护机器人需求', summary: '从人口金字塔演变出发，分析长期照护体系与银发消费市场的结构性机遇。' },
    ],
  },
  {
    id: 'hot-extra-open-source',
    name: '开源大模型生态博弈',
    en: 'OPEN WEIGHTS AI',
    tag: '知乎热议 · 开发者焦点',
    desc: '开源权重追平闭源、本地端侧推理与开发者生态话语权之争。',
    seeds: [
      { title: '开源大模型如何在效率与推理能力上追平闭源旗舰？架构创新与社区飞轮', summary: '梳理 MoE 稀疏专家、强化学习后训练与端侧量化推理如何重塑全球 AI 竞争版图。' },
    ],
  },
  {
    id: 'hot-extra-outdoor-wave',
    name: '户外运动与疗愈消费',
    en: 'OUTDOOR & WELLNESS',
    tag: '知乎热议 · 生活方式',
    desc: '越野徒步、骑行露营与城市人重返自然的身心疗愈潮流。',
    seeds: [
      { title: '为什么越来越多都市人迷上徒步、骑行与马拉松？自然暴露与心流恢复', summary: '结合运动心理与消费趋势解析户外文化从硬核小众走向大众生活方式的底层动因。' },
    ],
  },
]);

// 向后兼容：导出一个 36 域合并目录常量（12 宏观 + 24 代表细分）供外部静态检查或旧脚本引用
export const ONBOARDING_DOMAIN_CATALOG = Object.freeze([
  ...ROUND1_MACRO_DOMAINS,
  ...Object.values(SUBDOMAINS_BY_PARENT)
    .flatMap((list) => list.slice(0, 2))
    .slice(0, 24)
    .map((d, idx) => ({ ...d, round: idx < 12 ? 2 : 3 })),
]);

const ALL_STATIC_DOMAINS_BY_ID = new Map([
  ...ROUND1_MACRO_DOMAINS.map((d) => [d.id, d]),
  ...Object.values(SUBDOMAINS_BY_PARENT).flat().map((d) => [d.id, d]),
  ...ZHIHU_HOT_FALLBACK_EXTRA.map((d) => [d.id, d]),
]);

const ROUND2_LLM_INSTRUCTIONS = [
  '你是「远地点计划 2091」的领航 AI 星冕。用户刚刚在第 1 轮选择了若干宏观大领域（以及可能的自定义方向），请你据此推荐 4~8 个更具体、更细分、有知识深度的中文子领域（供第 2 轮选择）。',
  '硬性要求：',
  '1. 细分领域必须紧扣用户第 1 轮选中的大类或自定义方向（例如选了「科学研究」则展开「数学」「量子物理」「计算机理论」等；若用户输入了自定义方向则给出其下属细分方向）；',
  '2. 绝对不可与已排除的领域名称重复；',
  '3. 每个细分领域提供：name（3~10字中文名）、en（简短全大写英文代码）、parentName（对应的第 1 轮大类或自定义主题名）、desc（16~38字简介）、seedTitle（1 条代表性知识点标题）、seedSummary（40~90字核心原理摘要）；',
  '4. 只输出严格合法 JSON 对象，不要 Markdown 代码块。',
  'JSON 格式：{ "domains": [{ "name": "...", "en": "...", "parentName": "...", "desc": "...", "seedTitle": "...", "seedSummary": "..." }] }',
].join('\n');

const ROUND3_HOT_CURATE_INSTRUCTIONS = [
  '你是「远地点计划 2091」的知乎热榜多元星域策展官。第 3 轮完全独立于用户前两轮的个人选择，旨在展示当下知乎热榜上最热门、最具多元化跨界魅力的 12 个讨论领域。',
  '硬性要求：',
  '1. 严格排除娱乐八卦、情感狗血、纯水贴，但必须保持极高多元化：12 个领域应尽量覆盖科技、财经、影视文化、社会观察、美食生活、职场心理、游戏动漫、科学航天、历史人文、健康运动、汽车制造、国际教育等不同赛道；',
  '2. 绝不允许同一赛道或相近题材出现 2 张以上雷同卡片（每个赛道最多 1 张）；',
  '3. 仅需避免与已排除名单中的字段完全重名，不要刻意迎合前两轮偏好，保持独立热榜视野；',
  '4. 每个热榜领域尽量绑定 1~2 个候选中的真实帖子 key（matchedKeys 必须严格来自输入的候选 key）；',
  '5. 每个领域提供：name（4~12字中文热榜领域名）、en（简短全大写英文代码）、hotNote（如“知乎热榜 · 高赞讨论”）、desc（18~40字说明当下热榜在热议什么）、matchedKeys（数组）；',
  '6. 只输出严格合法 JSON 对象，不要 Markdown 代码块。',
  'JSON 格式：{ "domains": [{ "name": "...", "en": "...", "hotNote": "...", "desc": "...", "matchedKeys": ["..."] }] }',
].join('\n');

const CUSTOM_DOMAIN_SEED_INSTRUCTIONS = [
  '你是「远地点计划 2091」的知识星域初始数据构建 Agent。',
  '请针对用户自定义输入的知识领域，生成 2~3 条高质量、具象、适合转化为知识星球的初始知识条目（不写泛泛空话，每条直击一个具体原理、方法或经典案例）。',
  '只输出严格合法的 JSON 对象，不要 Markdown 代码块或多余解释：',
  '{',
  '  "records": [',
  '    { "title": "具象知识标题（12-36字）", "summary": "核心原理、机制或洞见摘要（50-130字）" }',
  '  ]',
  '}',
].join('\n');

function normalizeNameKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[\s·\-_/\\,，。、“”"''()（）]+/g, '')
    .trim();
}

function makeStableId(prefix, text) {
  const hash = createHash('sha1').update(`${prefix}:${text}`).digest('hex').slice(0, 10);
  return `${prefix}-${hash}`;
}

function toPublicDomainCard(d, round) {
  return {
    id: d.id,
    round,
    name: d.name,
    en: d.en || 'SECTOR',
    tag: d.tag || (round === 3 ? '知乎热议' : round === 2 ? '细分星域' : '宏观大类'),
    desc: d.desc || '',
    ...(d.parentName ? { parentName: d.parentName } : {}),
    ...(d.hotMetric ? { hotMetric: d.hotMetric } : {}),
  };
}

export function getDomainsForRound(round = 1, excludedIds = []) {
  const excludedSet = new Set(Array.isArray(excludedIds) ? excludedIds : []);
  const r = Math.max(1, Math.min(ONBOARDING_TOTAL_ROUNDS, Number(round) || 1));
  if (r === 1) {
    return ROUND1_MACRO_DOMAINS
      .filter((d) => !excludedSet.has(d.id))
      .slice(0, ONBOARDING_DOMAINS_PER_ROUND)
      .map((d) => toPublicDomainCard(d, 1));
  }
  const pool = ONBOARDING_DOMAIN_CATALOG.filter((d) => d.round === r && !excludedSet.has(d.id));
  const fallback = ONBOARDING_DOMAIN_CATALOG.filter((d) => d.round !== r && !excludedSet.has(d.id));
  return [...pool, ...fallback]
    .slice(0, ONBOARDING_DOMAINS_PER_ROUND)
    .map((d) => toPublicDomainCard(d, r));
}

function createEmptyOnboardingState() {
  return {
    schemaVersion: 2,
    completed: false,
    completedAt: null,
    currentRound: 1,
    totalRounds: ONBOARDING_TOTAL_ROUNDS,
    presentedDomainIds: [],
    presentedDomainNames: [],
    rounds: [],
    dynamicCandidates: {
      round2: [],
      round3: [],
    },
    roundMeta: {
      round2Basis: [],
      round3SearchPostsCount: 0,
      round3Source: 'zhihu_search',
    },
    oauthCache: {
      fetched: false,
      records: [],
      followees: [],
      summary: null,
      fetchDurationMs: 0,
      fetchedAt: null,
    },
    updatedAt: null,
  };
}

let tmpWriteSeq = 0;

async function atomicWriteJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  tmpWriteSeq = (tmpWriteSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${tmpWriteSeq}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await rename(tmpPath, filePath);
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function toOnboardingRecord({
  domainName,
  title,
  summary,
  url = null,
  author = '远地点知识档案',
  contentType = 'article',
  voteCount = 1280,
  commentCount = 96,
  key = null,
  contentId = null,
}) {
  const cleanTitle = String(title || '').trim();
  const cleanSummary = String(summary || '').trim();
  const cleanDomain = String(domainName || '知识探索').trim();
  const hash = createHash('sha1').update(`${cleanDomain}|${cleanTitle}`).digest('hex').slice(0, 12);
  const cid = contentId || `ob_${hash}`;
  const recKey = key || `${contentType}:${cid}`;
  return {
    key: recKey,
    contentId: cid,
    contentType,
    kinds: ['collections'],
    title: cleanTitle,
    summary: cleanSummary,
    author: String(author || '远地点知识档案').trim(),
    url: url ? contentUrl(url, contentType, cid) || url : null,
    topics: [{ id: null, name: cleanDomain }],
    voteCount: Number.isFinite(Number(voteCount)) ? Number(voteCount) : 1280,
    commentCount: Number.isFinite(Number(commentCount)) ? Number(commentCount) : 96,
    sourceReadTime: String(Math.floor(Date.now() / 1000)),
  };
}

function scoreHotPost(item) {
  const votes = Math.max(0, Number(item?.voteCount) || 0);
  const comments = Math.max(0, Number(item?.commentCount) || 0);
  const views = Math.max(0, Number(item?.viewCount) || 0);
  const rank = Number.isFinite(Number(item?.rankingScore)) ? Number(item.rankingScore) * 2.5 : 0;
  return Math.log1p(votes) * 1.7 + Math.log1p(comments) * 1.3 + Math.log1p(views) * 0.25 + rank;
}

function formatHotMetric(posts = []) {
  if (!posts.length) return '知乎热议';
  const topVote = Math.max(0, ...posts.map((p) => Number(p?.voteCount) || 0));
  const topComment = Math.max(0, ...posts.map((p) => Number(p?.commentCount) || 0));
  if (topVote >= 10000) return `知乎热议 · ${(topVote / 10000).toFixed(1)}万赞`;
  if (topVote >= 1000) return `知乎热议 · ${(topVote / 1000).toFixed(1)}k赞`;
  if (topVote > 0) return `知乎热议 · ${topVote}赞`;
  if (topComment > 0) return `知乎热议 · ${topComment}评`;
  return '知乎热议 · 实时检索';
}

export function createOnboardingAgent({
  accountManager,
  starMapStore,
  searchTool,
  getModel,
  pushLog = () => {},
} = {}) {
  const writeChains = new Map();

  function getStatePath() {
    const accountDir = accountManager.getAccountDir();
    if (!accountDir) return null;
    return path.join(accountDir, 'onboarding.json');
  }

  function enqueueAccountWrite(accountKey, fn) {
    const prev = writeChains.get(accountKey) || Promise.resolve();
    const task = prev.then(fn, fn);
    writeChains.set(accountKey, task.catch(() => {}));
    return task;
  }

  async function readState() {
    const filePath = getStatePath();
    if (!filePath) return createEmptyOnboardingState();
    const saved = await readJsonSafe(filePath, null);
    if (!saved || typeof saved !== 'object') return createEmptyOnboardingState();
    const empty = createEmptyOnboardingState();
    return {
      ...empty,
      ...saved,
      totalRounds: ONBOARDING_TOTAL_ROUNDS,
      presentedDomainIds: Array.isArray(saved.presentedDomainIds) ? [...new Set(saved.presentedDomainIds)] : [],
      presentedDomainNames: Array.isArray(saved.presentedDomainNames) ? [...new Set(saved.presentedDomainNames)] : [],
      rounds: Array.isArray(saved.rounds) ? saved.rounds : [],
      dynamicCandidates: {
        round2: Array.isArray(saved.dynamicCandidates?.round2) ? saved.dynamicCandidates.round2 : [],
        round3: Array.isArray(saved.dynamicCandidates?.round3) ? saved.dynamicCandidates.round3 : [],
      },
      roundMeta: {
        ...empty.roundMeta,
        ...(saved.roundMeta && typeof saved.roundMeta === 'object' ? saved.roundMeta : {}),
      },
      oauthCache: {
        ...empty.oauthCache,
        ...(saved.oauthCache && typeof saved.oauthCache === 'object' ? saved.oauthCache : {}),
      },
    };
  }

  async function writeState(nextState) {
    const filePath = getStatePath();
    const accountKey = accountManager.getActiveAccount()?.key;
    if (!filePath || !accountKey) {
      throw Object.assign(new Error('请先登录后再进行初始兴趣引导。'), { status: 401 });
    }
    return enqueueAccountWrite(accountKey, async () => {
      const payload = {
        ...nextState,
        updatedAt: new Date().toISOString(),
      };
      await atomicWriteJson(filePath, payload);
      return payload;
    });
  }

  async function computeNeedsOnboarding(savedState = null) {
    if (!accountManager.isAuthenticated()) return false;
    const state = savedState || (await readState());
    if (state.completed) return false;
    if (state.rounds.length > 0) return true;
    const starMap = await starMapStore.read();
    const existingPlanets = Array.isArray(starMap?.planets) ? starMap.planets.length : 0;
    return existingPlanets === 0;
  }

  // ===== 第 2 轮动态生成：根据第 1 轮选中的大类与自定义输入展开 12 个细分领域 =====
  async function generateRound2SubDomains({ selectedMacroIds = [], selectedMacroNames = [], customDomains = [], excludedIds = [], excludedNames = [] }) {
    const usedIds = new Set(excludedIds);
    const usedNames = new Set(excludedNames.map(normalizeNameKey).filter(Boolean));
    const result = [];

    const tryAdd = (candidate) => {
      if (!candidate?.id || !candidate?.name) return false;
      const norm = normalizeNameKey(candidate.name);
      if (!norm || usedIds.has(candidate.id) || usedNames.has(norm)) return false;
      usedIds.add(candidate.id);
      usedNames.add(norm);
      result.push(candidate);
      return true;
    };

    // 1. 先按用户第 1 轮选中的宏观大类轮询（Round-Robin）取出对应的精准细分领域
    const parentQueues = selectedMacroIds
      .map((pid) => (Array.isArray(SUBDOMAINS_BY_PARENT[pid]) ? [...SUBDOMAINS_BY_PARENT[pid]] : []))
      .filter((q) => q.length > 0);

    let cursor = 0;
    while (result.length < ONBOARDING_DOMAINS_PER_ROUND && parentQueues.some((q) => q.length > 0)) {
      const queue = parentQueues[cursor % parentQueues.length];
      cursor += 1;
      if (!queue.length) continue;
      const next = queue.shift();
      tryAdd(next);
    }

    // 2. 若用户在第 1 轮输入了自定义方向，或选的大类偏少导致细分不足 12 个，则请 LLM 动态生成贴合的细分领域
    const needLlmBranching = customDomains.length > 0 || result.length < ONBOARDING_DOMAINS_PER_ROUND;
    if (needLlmBranching && typeof getModel === 'function') {
      try {
        const { model } = await getModel();
        if (model) {
          const basisText = [...selectedMacroNames, ...customDomains].join('、') || '跨学科综合探索';
          const llmCount = Math.min(8, Math.max(4, ONBOARDING_DOMAINS_PER_ROUND - result.length + (customDomains.length ? 3 : 0)));
          const json = await generateStructuredJson({
            model,
            instructions: ROUND2_LLM_INSTRUCTIONS,
            prompt: [
              `用户第 1 轮选择的宏观领域：${selectedMacroNames.join('、') || '（无）'}`,
              `用户第 1 轮自定义输入的领域：${customDomains.join('、') || '（无）'}`,
              `请围绕「${basisText}」生成 ${llmCount} 个更具体的细分知识领域（例如选择科学研究可给出数学、物理、计算机理论等）。`,
              `严禁重复以下已出现的领域：${[...excludedNames, ...result.map((x) => x.name)].join('、')}`,
            ].join('\n'),
            temperature: 0.35,
            timeoutMs: 12_000,
          });
          const llmDomains = Array.isArray(json?.domains) ? json.domains : [];
          // 若用户有自定义输入，优先把 LLM 针对自定义输入的细分插到前排展示
          const customFirst = [];
          for (const item of llmDomains) {
            const name = String(item?.name || '').trim().slice(0, 16);
            if (name.length < 2) continue;
            const parentName = String(item?.parentName || customDomains[0] || selectedMacroNames[0] || '定向细分').trim().slice(0, 12);
            const built = {
              id: makeStableId('sub-llm', name),
              round: 2,
              name,
              en: String(item?.en || 'SPECIALIZED SECTOR').toUpperCase().slice(0, 26),
              tag: `${parentName} · 细分`,
              parentName,
              desc: String(item?.desc || `围绕「${parentName}」展开的垂直细分知识方向。`).trim().slice(0, 48),
              seeds: [
                {
                  title: String(item?.seedTitle || `${name}核心理论与代表性研究脉络`).trim(),
                  summary: String(item?.seedSummary || `系统梳理「${name}」的关键概念、核心机制与实践前沿，作为该细分星域的初始知识节点。`).trim(),
                },
                {
                  title: `${name}的典型应用场景与进阶思考框架`,
                  summary: `结合「${parentName}」背景，拆解「${name}」在真实问题中的核心方法与延伸方向。`,
                },
              ],
            };
            if (customDomains.length > 0 && customFirst.length < 4) {
              const norm = normalizeNameKey(built.name);
              if (norm && !usedIds.has(built.id) && !usedNames.has(norm)) {
                usedIds.add(built.id);
                usedNames.add(norm);
                customFirst.push(built);
              }
            } else if (result.length < ONBOARDING_DOMAINS_PER_ROUND) {
              tryAdd(built);
            }
          }
          if (customFirst.length > 0) {
            result.splice(0, 0, ...customFirst);
            if (result.length > ONBOARDING_DOMAINS_PER_ROUND) {
              result.length = ONBOARDING_DOMAINS_PER_ROUND;
            }
          }
        }
      } catch (err) {
        pushLog('远地点计划', `第 2 轮大模型细分扩展降级为内置细分图谱：${err?.message || '跳过'}`);
      }
    }

    // 3. 若仍不足 12 个（例如仅选 1 个大类且离线无模型），从关联大类的细分池平滑补足
    if (result.length < ONBOARDING_DOMAINS_PER_ROUND) {
      const relatedMacroIds = [];
      for (const pid of selectedMacroIds) {
        for (const rel of RELATED_MACRO_MAP[pid] || []) {
          if (!selectedMacroIds.includes(rel) && !relatedMacroIds.includes(rel)) {
            relatedMacroIds.push(rel);
          }
        }
      }
      for (const d of ROUND1_MACRO_DOMAINS) {
        if (!selectedMacroIds.includes(d.id) && !relatedMacroIds.includes(d.id)) {
          relatedMacroIds.push(d.id);
        }
      }
      for (const relPid of relatedMacroIds) {
        for (const sub of SUBDOMAINS_BY_PARENT[relPid] || []) {
          if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
          tryAdd(sub);
        }
        if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
      }
    }

    return result.slice(0, ONBOARDING_DOMAINS_PER_ROUND).map((d) => ({
      ...d,
      round: 2,
    }));
  }

  // ===== 第 3 轮动态生成：调用知乎搜索工具获取知乎当下讨论度最高的热门领域 =====
  async function generateRound3HotDomains({ excludedIds = [], excludedNames = [] }) {
    const usedIds = new Set(excludedIds);
    const usedNames = new Set(excludedNames.map(normalizeNameKey).filter(Boolean));

    // 1. 完全独立于前两轮：并行调用知乎搜索工具横跨全部 12 个多元化热榜赛道（每赛道取前 3 条高互动热帖）
    const selectedQueries = ZHIHU_HOT_SEARCH_QUERIES;
    const bucketResults = await Promise.all(
      selectedQueries.map(async (q) => {
        if (!searchTool || typeof searchTool.search !== 'function') {
          return { meta: q, items: [] };
        }
        try {
          const res = await searchTool.search(q.query, { limit: 3 });
          const raw = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
          const clean = raw
            .filter((item) => item && String(item.title || '').trim().length >= 5 && !NOISE_RE.test(`${item.title} ${item.excerpt || ''}`))
            .sort((a, b) => scoreHotPost(b) - scoreHotPost(a));
          return { meta: q, items: clean };
        } catch {
          return { meta: q, items: [] };
        }
      }),
    );

    // 按 12 个赛道均衡轮询采样，保证送入策展与兜底池的内容高度多元、绝不扎堆单一领域
    const allHotPostsMap = new Map();
    const balancedPosts = [];
    for (let rankIdx = 0; rankIdx < 3; rankIdx += 1) {
      for (const bucket of bucketResults) {
        const item = bucket.items[rankIdx];
        if (item?.key && !allHotPostsMap.has(item.key)) {
          const enriched = { ...item, _bucketMeta: bucket.meta };
          allHotPostsMap.set(item.key, enriched);
          balancedPosts.push(enriched);
        }
      }
    }
    const allHotPosts = balancedPosts;
    const searchPostsCount = allHotPosts.length;

    const result = [];
    const tryAddHot = (candidate) => {
      if (!candidate?.id || !candidate?.name) return false;
      const norm = normalizeNameKey(candidate.name);
      if (!norm || usedIds.has(candidate.id) || usedNames.has(norm)) return false;
      usedIds.add(candidate.id);
      usedNames.add(norm);
      result.push(candidate);
      return true;
    };

    // 2. 优先用 LLM 从真实知乎搜索热帖中提炼 12 个当下最热门、讨论度最高的知识领域
    if (allHotPosts.length >= 4 && typeof getModel === 'function') {
      try {
        const { model } = await getModel();
        if (model) {
          const postBriefs = allHotPosts.slice(0, 30).map((p) => ({
            key: p.key,
            track: p._bucketMeta?.fallbackDomain || '',
            title: String(p.title || '').slice(0, 60),
            excerpt: String(p.excerpt || '').slice(0, 80),
            votes: p.voteCount ?? 0,
            comments: p.commentCount ?? 0,
          }));
          const json = await generateStructuredJson({
            model,
            instructions: ROUND3_HOT_CURATE_INSTRUCTIONS,
            prompt: [
              `已通过知乎搜索工具获取的近期高互动讨论帖（共 ${postBriefs.length} 条）：`,
              JSON.stringify(postBriefs),
              `严禁重复前两轮已出现的领域：${excludedNames.join('、')}`,
              '请从中提炼 12 个知乎讨论度高、最热门且互不重复的知识领域。',
            ].join('\n'),
            temperature: 0.3,
            timeoutMs: 14_000,
          });
          const curated = Array.isArray(json?.domains) ? json.domains : [];
          for (const item of curated) {
            if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
            const name = String(item?.name || '').trim().slice(0, 16);
            if (name.length < 2) continue;
            const matchedPosts = (Array.isArray(item?.matchedKeys) ? item.matchedKeys : [])
              .map((k) => allHotPostsMap.get(String(k)))
              .filter(Boolean)
              .slice(0, 2);
            const hotMetric = matchedPosts.length > 0
              ? formatHotMetric(matchedPosts)
              : String(item?.hotNote || '知乎热议 · 热门领域').trim().slice(0, 20);
            tryAddHot({
              id: makeStableId('hot-zhihu', name),
              round: 3,
              name,
              en: String(item?.en || 'ZHIHU TRENDING').toUpperCase().slice(0, 26),
              tag: hotMetric,
              hotMetric,
              desc: String(item?.desc || (matchedPosts[0]?.title ? `热议焦点：${matchedPosts[0].title}` : '知乎当前高讨论度热门知识领域。')).trim().slice(0, 50),
              matchedRecords: matchedPosts.map((p) =>
                toOnboardingRecord({
                  domainName: name,
                  title: p.title,
                  summary: p.excerpt || `知乎高讨论度热议内容：${p.title}`,
                  url: p.url || null,
                  author: p.author || '知乎热议答主',
                  contentType: p.contentType || 'article',
                  voteCount: p.voteCount ?? 1800,
                  commentCount: p.commentCount ?? 120,
                  key: p.key,
                  contentId: p.contentId,
                }),
              ),
              seeds: matchedPosts.length
                ? []
                : [
                    {
                      title: `${name}：知乎高赞深度讨论脉络与核心观点梳理`,
                      summary: String(item?.desc || `聚焦「${name}」在知乎引发广泛探讨的核心议题、底层逻辑与最新进展。`),
                    },
                  ],
            });
          }
        }
      } catch (err) {
        pushLog('远地点计划', `第 3 轮知乎热议 LLM 提炼降级为实时搜索直出聚合：${err?.message || '跳过'}`);
      }
    }

    // 3. 若未满 12 个，直接从实时知乎搜索各分桶的高互动帖子构造热门星域卡片
    if (result.length < ONBOARDING_DOMAINS_PER_ROUND) {
      for (const bucket of bucketResults) {
        if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
        const topPosts = bucket.items.slice(0, 2);
        const domainName = bucket.meta.fallbackDomain;
        const hotMetric = formatHotMetric(topPosts);
        const desc = topPosts[0]?.title
          ? `热议：${String(topPosts[0].title).slice(0, 40)}`
          : `知乎当前围绕「${domainName}」的高讨论度热门知识领域。`;
        tryAddHot({
          id: makeStableId('hot-bucket', domainName),
          round: 3,
          name: domainName,
          en: bucket.meta.en,
          tag: hotMetric,
          hotMetric,
          desc,
          matchedRecords: topPosts.map((p) =>
            toOnboardingRecord({
              domainName,
              title: p.title,
              summary: p.excerpt || `知乎热议高赞讨论：${p.title}`,
              url: p.url || null,
              author: p.author || '知乎热议答主',
              contentType: p.contentType || 'article',
              voteCount: p.voteCount ?? 1800,
              commentCount: p.commentCount ?? 120,
              key: p.key,
              contentId: p.contentId,
            }),
          ),
          seeds: topPosts.length
            ? []
            : [
                {
                  title: `${domainName}：当下热门讨论焦点与核心背景解析`,
                  summary: `围绕知乎高讨论度话题「${domainName}」梳理关键变量、技术/社会背景与主流观点交锋。`,
                },
              ],
        });
      }
    }

    // 4. 补足剩余 6 个预设高热议查询方向 + 额外兜底热门池，确保稳定凑满 12 个严格不重复的热门领域
    if (result.length < ONBOARDING_DOMAINS_PER_ROUND) {
      for (const q of ZHIHU_HOT_SEARCH_QUERIES.slice(6)) {
        if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
        tryAddHot({
          id: makeStableId('hot-q', q.fallbackDomain),
          round: 3,
          name: q.fallbackDomain,
          en: q.en,
          tag: '知乎热议 · 热门榜单',
          hotMetric: '知乎热议 · 热门榜单',
          desc: `知乎高讨论度热门板块，聚焦「${q.fallbackDomain}」一线深度回答与观点交锋。`,
          seeds: [
            {
              title: `${q.fallbackDomain}：知乎高赞长文核心洞见与前沿趋势拆解`,
              summary: `聚焦「${q.fallbackDomain}」在知乎社区持续引发热议的关键议题、产业变化与底层规律。`,
            },
          ],
        });
      }
    }

    if (result.length < ONBOARDING_DOMAINS_PER_ROUND) {
      for (const extra of ZHIHU_HOT_FALLBACK_EXTRA) {
        if (result.length >= ONBOARDING_DOMAINS_PER_ROUND) break;
        tryAddHot({
          ...extra,
          round: 3,
          hotMetric: extra.tag,
        });
      }
    }

    pushLog(
      '远地点计划',
      `第 3 轮知乎热议星域探测完成：实时检索 ${searchPostsCount} 条高互动讨论帖，提炼 ${result.length} 个不重复热门领域`,
    );

    return {
      domains: result.slice(0, ONBOARDING_DOMAINS_PER_ROUND),
      searchPostsCount,
    };
  }

  function resolveCandidatePoolForRound(state, round) {
    if (round === 1) return [...ROUND1_MACRO_DOMAINS];
    if (round === 2) {
      if (state.dynamicCandidates?.round2?.length > 0) {
        return state.dynamicCandidates.round2;
      }
      // 兜底兼容：若状态缺少 round2 动态候选，按第 1 轮已选或默认大类补出
      const r1 = (state.rounds || []).find((r) => Number(r.round) === 1);
      const pids = r1?.selectedDomainIds?.length ? r1.selectedDomainIds : ['macro-science', 'macro-dev', 'macro-econ'];
      const list = [];
      for (const pid of pids) {
        list.push(...(SUBDOMAINS_BY_PARENT[pid] || []));
      }
      return list.slice(0, ONBOARDING_DOMAINS_PER_ROUND);
    }
    if (round === 3) {
      if (state.dynamicCandidates?.round3?.length > 0) {
        return state.dynamicCandidates.round3;
      }
      return ZHIHU_HOT_SEARCH_QUERIES.slice(0, ONBOARDING_DOMAINS_PER_ROUND).map((q) => ({
        id: makeStableId('hot-q', q.fallbackDomain),
        round: 3,
        name: q.fallbackDomain,
        en: q.en,
        tag: '知乎热议 · 热门榜单',
        desc: `知乎高讨论度热门板块：${q.fallbackDomain}`,
      }));
    }
    return [];
  }

  async function getPublicState() {
    const authenticated = accountManager.isAuthenticated();
    const account = accountManager.getActiveAccount();
    if (!authenticated || !account) {
      return {
        authenticated: false,
        needsOnboarding: false,
        completed: false,
        currentRound: 1,
        totalRounds: ONBOARDING_TOTAL_ROUNDS,
        roundDomains: [],
        roundsSummary: [],
        roundMeta: { round2Basis: [], round3SearchPostsCount: 0 },
        oauthPrefetched: false,
        oauthRecordCount: 0,
        oauthSummary: null,
        account: null,
      };
    }

    const state = await readState();
    const needsOnboarding = await computeNeedsOnboarding(state);
    const currentRound = Math.max(1, Math.min(ONBOARDING_TOTAL_ROUNDS, Number(state.currentRound) || 1));
    const pool = state.completed ? [] : resolveCandidatePoolForRound(state, currentRound);
    const roundDomains = pool.map((d) => toPublicDomainCard(d, currentRound));

    return {
      authenticated: true,
      needsOnboarding,
      completed: Boolean(state.completed),
      completedAt: state.completedAt || null,
      currentRound,
      totalRounds: ONBOARDING_TOTAL_ROUNDS,
      allRoundsDone: state.rounds.length >= ONBOARDING_TOTAL_ROUNDS,
      roundDomains,
      roundMeta: state.roundMeta || { round2Basis: [], round3SearchPostsCount: 0 },
      roundsSummary: state.rounds.map((r) => ({
        round: r.round,
        selectedDomainIds: r.selectedDomainIds || [],
        selectedDomainNames: r.selectedDomainNames || [],
        customDomains: r.customDomains || [],
        builtCount: Array.isArray(r.generatedRecords) ? r.generatedRecords.length : 0,
        completedAt: r.completedAt || null,
      })),
      oauthPrefetched: Boolean(state.oauthCache?.fetched),
      oauthRecordCount: Array.isArray(state.oauthCache?.records) ? state.oauthCache.records.length : 0,
      oauthSummary: state.oauthCache?.summary || null,
      account: {
        key: account.key,
        nickname: account.nickname || '领航员',
        provider: account.provider || 'oauth',
      },
    };
  }

  async function saveOAuthPrefetch({ records = [], followees = [], summary = null, fetchDurationMs = 0 }) {
    const state = await readState();
    state.oauthCache = {
      fetched: true,
      records: Array.isArray(records) ? records : [],
      followees: Array.isArray(followees) ? followees : [],
      summary: summary || null,
      fetchDurationMs: Number(fetchDurationMs) || 0,
      fetchedAt: new Date().toISOString(),
    };
    await writeState(state);
    return state.oauthCache;
  }

  async function buildCustomDomainRecords(customTopic) {
    const cleanTopic = String(customTopic || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!cleanTopic) return { records: [], searchHits: 0 };

    // 1. 优先调用知乎搜索工具实时检索该自定义领域的高互动知识内容
    if (searchTool && typeof searchTool.search === 'function') {
      try {
        const res = await searchTool.search(`${cleanTopic} 原理 深度 解析`, { limit: 6 });
        const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        const usable = items
          .filter((item) => item && String(item.title || '').trim().length >= 4)
          .slice(0, 3);
        if (usable.length > 0) {
          const mapped = usable.map((item, idx) =>
            toOnboardingRecord({
              domainName: cleanTopic,
              title: item.title,
              summary: item.excerpt || item.summary || `围绕「${cleanTopic}」检索到的高价值知识探讨。`,
              url: item.url || null,
              author: item.author || '知乎答主',
              contentType: item.contentType || 'article',
              voteCount: item.voteCount ?? 920 - idx * 80,
              commentCount: item.commentCount ?? 64,
              key: item.key || null,
              contentId: item.contentId || null,
            }),
          );
          return { records: mapped, searchHits: mapped.length };
        }
      } catch (err) {
        pushLog('远地点计划', `自定义领域「${cleanTopic}」知乎搜索降级：${err?.message || '请求异常'}`);
      }
    }

    // 2. 搜索无结果或离线时，尝试由大模型构建结构化知识种子
    if (typeof getModel === 'function') {
      try {
        const { model } = await getModel();
        if (model) {
          const json = await generateStructuredJson({
            model,
            instructions: CUSTOM_DOMAIN_SEED_INSTRUCTIONS,
            prompt: `用户自定义探索领域：${cleanTopic}\n请输出 2 条该领域最具代表性的核心知识条目 JSON。`,
            temperature: 0.3,
            timeoutMs: 20_000,
          });
          const list = Array.isArray(json?.records) ? json.records.filter((x) => x?.title && x?.summary).slice(0, 3) : [];
          if (list.length > 0) {
            return {
              records: list.map((x) =>
                toOnboardingRecord({
                  domainName: cleanTopic,
                  title: x.title,
                  summary: x.summary,
                }),
              ),
              searchHits: 0,
            };
          }
        }
      } catch {
        // 回退至规则种子
      }
    }

    // 3. 兜底规则知识条目
    return {
      records: [
        toOnboardingRecord({
          domainName: cleanTopic,
          title: `${cleanTopic}核心框架与关键概念图谱`,
          summary: `系统梳理「${cleanTopic}」的基础理论脉络、核心问题域与关键方法论，作为远地点计划的初始认知坐标。`,
        }),
        toOnboardingRecord({
          domainName: cleanTopic,
          title: `${cleanTopic}前沿趋势与典型实践案例解析`,
          summary: `聚焦「${cleanTopic}」在当代研究与实践中的代表性突破与演进方向，帮助领航员快速建立全局视野。`,
        }),
      ],
      searchHits: 0,
    };
  }

  function buildCandidateRecords(domain) {
    // 若第 3 轮热门领域已绑定了真实知乎搜索热帖，优先直接使用真实热帖！
    if (Array.isArray(domain?.matchedRecords) && domain.matchedRecords.length > 0) {
      return domain.matchedRecords;
    }
    const seeds = Array.isArray(domain?.seeds) ? domain.seeds : [];
    if (seeds.length > 0) {
      return seeds.map((seed) =>
        toOnboardingRecord({
          domainName: domain.name,
          title: seed.title,
          summary: seed.summary,
        }),
      );
    }
    return [
      toOnboardingRecord({
        domainName: domain.name,
        title: `${domain.name}核心知识脉络与热点议题解析`,
        summary: domain.desc || `围绕「${domain.name}」梳理核心原理、前沿讨论与关键视角。`,
      }),
    ];
  }

  async function submitRound({ round, selectedDomainIds = [], customDomains = [] } = {}) {
    const state = await readState();
    const targetRound = Math.max(1, Math.min(ONBOARDING_TOTAL_ROUNDS, Number(round) || state.currentRound || 1));

    const allowedDomains = resolveCandidatePoolForRound(state, targetRound);
    const allowedById = new Map(allowedDomains.map((d) => [d.id, d]));

    const cleanSelectedIds = [...new Set((Array.isArray(selectedDomainIds) ? selectedDomainIds : []).map((x) => String(x || '').trim()))]
      .filter((id) => allowedById.has(id));

    const cleanCustom = [...new Set(
      (Array.isArray(customDomains) ? customDomains : [])
        .map((x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 40))
        .filter((x) => x.length >= 2),
    )].slice(0, 6);

    if (cleanSelectedIds.length === 0 && cleanCustom.length === 0) {
      throw Object.assign(new Error('请至少选择一个感兴趣的方向，或输入一个自定义探索领域。'), { status: 400 });
    }

    const generatedRecords = [];
    const selectedDomainNames = [];

    for (const id of cleanSelectedIds) {
      const domain = allowedById.get(id) || ALL_STATIC_DOMAINS_BY_ID.get(id);
      if (!domain) continue;
      selectedDomainNames.push(domain.name);
      generatedRecords.push(...buildCandidateRecords(domain));
    }

    let customSearchCount = 0;
    if (cleanCustom.length > 0) {
      const customResults = await Promise.all(cleanCustom.map((topic) => buildCustomDomainRecords(topic)));
      for (const res of customResults) {
        generatedRecords.push(...res.records);
        customSearchCount += res.searchHits;
      }
    }

    // 按 key 去重
    const dedupMap = new Map();
    for (const rec of generatedRecords) {
      if (rec?.key && !dedupMap.has(rec.key)) dedupMap.set(rec.key, rec);
    }
    const finalRecords = [...dedupMap.values()];

    const roundEntry = {
      round: targetRound,
      presentedDomainIds: allowedDomains.map((d) => d.id),
      presentedDomainNames: allowedDomains.map((d) => d.name),
      selectedDomainIds: cleanSelectedIds,
      selectedDomainNames,
      customDomains: cleanCustom,
      generatedRecords: finalRecords,
      completedAt: new Date().toISOString(),
    };

    state.rounds = [
      ...state.rounds.filter((r) => Number(r.round) !== targetRound),
      roundEntry,
    ].sort((a, b) => Number(a.round) - Number(b.round));

    state.presentedDomainIds = [
      ...new Set(state.rounds.flatMap((r) => (Array.isArray(r.presentedDomainIds) ? r.presentedDomainIds : []))),
    ];
    state.presentedDomainNames = [
      ...new Set(state.rounds.flatMap((r) => (Array.isArray(r.presentedDomainNames) ? r.presentedDomainNames : []))),
    ];

    const allRoundsDone = state.rounds.length >= ONBOARDING_TOTAL_ROUNDS;
    state.currentRound = allRoundsDone
      ? ONBOARDING_TOTAL_ROUNDS
      : Math.min(ONBOARDING_TOTAL_ROUNDS, targetRound + 1);

    // ===== 动态生成下一轮候选星域 =====
    let nextDomains = [];
    if (!allRoundsDone && state.currentRound === 2) {
      // 第 1 轮提交后：依据用户选择的宏观大类与自定义方向，动态展开第 2 轮细分领域
      const round2List = await generateRound2SubDomains({
        selectedMacroIds: cleanSelectedIds,
        selectedMacroNames: selectedDomainNames,
        customDomains: cleanCustom,
        excludedIds: state.presentedDomainIds,
        excludedNames: state.presentedDomainNames,
      });
      state.dynamicCandidates.round2 = round2List;
      state.roundMeta.round2Basis = [...selectedDomainNames, ...cleanCustom];
      nextDomains = round2List.map((d) => toPublicDomainCard(d, 2));
    } else if (!allRoundsDone && state.currentRound === 3) {
      // 第 2 轮提交后：实时调用知乎搜索工具获取知乎讨论度高、最热门的 12 个领域
      const hotPack = await generateRound3HotDomains({
        excludedIds: state.presentedDomainIds,
        excludedNames: state.presentedDomainNames,
      });
      state.dynamicCandidates.round3 = hotPack.domains;
      state.roundMeta.round3SearchPostsCount = hotPack.searchPostsCount;
      state.roundMeta.round3Source = hotPack.searchPostsCount > 0 ? 'zhihu_live_search' : 'zhihu_hot_fallback';
      nextDomains = hotPack.domains.map((d) => toPublicDomainCard(d, 3));
    }

    await writeState(state);

    pushLog(
      '远地点计划',
      `第 ${targetRound}/${ONBOARDING_TOTAL_ROUNDS} 轮校准完成：已选 ${selectedDomainNames.length} 个领域、自定义 ${cleanCustom.length} 个方向，构建初始条目 ${finalRecords.length} 条`,
    );

    return {
      ok: true,
      round: targetRound,
      builtCount: finalRecords.length,
      customSearchCount,
      selectedDomainNames,
      customDomains: cleanCustom,
      allRoundsDone,
      nextRound: allRoundsDone ? null : state.currentRound,
      nextDomains,
      roundMeta: state.roundMeta,
    };
  }

  async function collectMergedRecordsForFinalize() {
    const state = await readState();
    const rawOAuth = (Array.isArray(state.oauthCache?.records) ? state.oauthCache.records : [])
      .filter((rec) => rec?.key)
      .slice()
      .sort((a, b) => scoreHotPost(b) - scoreHotPost(a));

    const roundQueues = (state.rounds || []).map((r) =>
      (Array.isArray(r.generatedRecords) ? r.generatedRecords : []).filter((rec) => rec?.key),
    );
    const totalRoundPool = roundQueues.reduce((sum, q) => sum + q.length, 0);

    // 均衡选取总条目，使初始星图稳定落在 20~30 颗星球区间（目标 22~28 条）
    const mergedMap = new Map();
    let oauthCount = 0;
    let onboardingRecordCount = 0;

    const tryPush = (rec, source) => {
      if (!rec?.key || mergedMap.has(rec.key)) return false;
      if (mergedMap.size >= ONBOARDING_INITIAL_MAX_RECORDS) return false;
      mergedMap.set(rec.key, rec);
      if (source === 'oauth') oauthCount += 1;
      else onboardingRecordCount += 1;
      return true;
    };

    // 1. 先按配额纳入 OAuth 收藏/创作（当引导条目充足时最多占 12 条，确保收藏与三轮兴趣均衡共存）
    const oauthQuota = Math.min(
      rawOAuth.length,
      totalRoundPool >= 14 ? 12 : Math.max(12, ONBOARDING_INITIAL_MAX_RECORDS - totalRoundPool),
    );
    for (let i = 0; i < oauthQuota; i += 1) {
      tryPush(rawOAuth[i], 'oauth');
    }

    // 2. 轮询三轮兴趣构建的初始数据，确保每一轮、每个选定方向都能进入初始星图
    const workingQueues = roundQueues.map((q) => [...q]);
    let qCursor = 0;
    while (mergedMap.size < ONBOARDING_INITIAL_MAX_RECORDS && workingQueues.some((q) => q.length > 0)) {
      const q = workingQueues[qCursor % workingQueues.length];
      qCursor += 1;
      if (!q.length) continue;
      tryPush(q.shift(), 'onboarding');
    }

    // 3. 若仍未达上限且 OAuth 收藏还有余量，优先从剩余 OAuth 收藏补足至上限
    for (let i = oauthQuota; i < rawOAuth.length && mergedMap.size < ONBOARDING_INITIAL_MAX_RECORDS; i += 1) {
      tryPush(rawOAuth[i], 'oauth');
    }

    // 4. 若用户每轮选得极少且无足够收藏导致总数低于 22 条，从用户已选第 1 轮大类的细分知识种子中自然补足至 22 条
    if (mergedMap.size < ONBOARDING_INITIAL_MIN_RECORDS) {
      const r1 = (state.rounds || []).find((r) => Number(r.round) === 1);
      const pickedMacroIds = Array.isArray(r1?.selectedDomainIds) && r1.selectedDomainIds.length
        ? r1.selectedDomainIds
        : ROUND1_MACRO_DOMAINS.slice(0, 4).map((d) => d.id);
      const supplementMacros = [...pickedMacroIds];
      for (const pid of pickedMacroIds) {
        for (const rel of RELATED_MACRO_MAP[pid] || []) {
          if (!supplementMacros.includes(rel)) supplementMacros.push(rel);
        }
      }
      for (const pid of supplementMacros) {
        for (const sub of SUBDOMAINS_BY_PARENT[pid] || []) {
          for (const rec of buildCandidateRecords(sub)) {
            if (mergedMap.size >= ONBOARDING_INITIAL_MIN_RECORDS) break;
            tryPush(rec, 'onboarding');
          }
          if (mergedMap.size >= ONBOARDING_INITIAL_MIN_RECORDS) break;
        }
        if (mergedMap.size >= ONBOARDING_INITIAL_MIN_RECORDS) break;
      }
    }

    return {
      state,
      mergedRecords: [...mergedMap.values()],
      oauthCount,
      onboardingRecordCount,
      followees: Array.isArray(state.oauthCache?.followees) ? state.oauthCache.followees : [],
      oauthSummary: state.oauthCache?.summary || null,
      fetchDurationMs: Number(state.oauthCache?.fetchDurationMs) || 0,
    };
  }

  async function markCompleted() {
    const state = await readState();
    state.completed = true;
    state.completedAt = new Date().toISOString();
    return writeState(state);
  }

  async function resetState() {
    const fresh = createEmptyOnboardingState();
    return writeState(fresh);
  }

  return {
    readState,
    getPublicState,
    computeNeedsOnboarding,
    saveOAuthPrefetch,
    submitRound,
    collectMergedRecordsForFinalize,
    markCompleted,
    resetState,
  };
}
