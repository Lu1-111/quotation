# 可知星域 · NOOSPHERE

**把你的知乎阅读足迹，变成一座可以飞进去的知识宇宙。**

一篇读过的文章，留下一颗星球。彼此相关的知识连成星链，逐渐长成星域。你可以飞近一颗星，翻回当时读过的原文，也可以沿着它跃迁，找到下一篇值得读的文章。

[下载 Windows 客户端](https://github.com/Lu1-111/quotation/releases/latest) · [在浏览器中运行](#在浏览器中运行) · [探索玩法](star-atlas/PLANET_EXPLORATION_GUIDE.md)

![可知星域网页首页，液态星球悬浮在入口中央](star-atlas/shots/noosphere-cover.webp)

*网页端实拍，使用内置演示数据。*

## 翻开你读过的宇宙

同步知乎浏览记录后，可知星域会提炼其中的知识点，按主题布置成三维星图。拖动鼠标绕恒星飞行，点击一颗星球查看知识摘要、阅读日期和出处。每个星域都可以命名，也可以切换视角回看整个星域。

![浏览器中的三维知识星图，主恒星与知识星球分布在不同轨道](star-atlas/shots/knowledge-atlas.webp)

在 **切换星图** 里，人工智能、认知心理学等不同主题各有一片星域。每张卡片显示星球的分布和数量，点击即可飞往那片星域。

![网页端星域选择面板，展示五片演示星域及其缩略星图](star-atlas/shots/sector-picker.webp)

## 沿着一颗星，读到下一颗

在星球详情里选择 **跃迁**，就能沿当前知识点发现关联的知乎文章。进入 **拓星** 后，前置概念会以卫星的形式陪你阅读。读完点亮星球，它就会落在你的星图上。

如果已有星域之外还有你想了解的领域，就用 **开拓新域** 选一个主题。第一篇文章点亮种子星球，后续的阅读逐步拨开迷雾。等星域积累了足够多的阅读，**星史** 会沿着星球讲述这段探索。

![星球检视面板，展示知识点摘要、阅读溯源与探索入口](star-atlas/shots/planet-inspection.webp)

## 开始体验

**Windows x64** · 下载并运行安装包，然后从开始菜单打开 **可知星域桌面客户端**。[GitHub Releases](https://github.com/Lu1-111/quotation/releases/latest)

### 在浏览器中运行

安装 Node.js 24 或更高版本，在仓库根目录运行以下命令。

```bash
cd star-atlas
npm ci
npm start
```

打开 [可知星域首页](http://127.0.0.1:3300/)。选择 **使用演示数据体验**，或用知乎 App 扫码导入自己的阅读足迹。按首次启动提示填写模型 API 地址、模型名称及服务商要求的密钥，再点击封面星球进入星图。

在 [数据工作台](http://127.0.0.1:3300/workbench) 可以管理账号、同步记录、配置模型，并查看画像和星球库。

## 项目模块

| 模块 | 内容 |
| --- | --- |
| [知识星图](star-atlas/README.md) | 浏览器端、三维渲染、阅读足迹提炼和数据工作台 |
| [桌面客户端](desktop-client/README.md) | Electron 客户端、Windows 安装包和本地服务管理 |
| [智能体](agent/README.md) | 问答、工作台和正式星图入口 |
| [数据采集](data-collection-service/README.md) | 本机采集器、采集 API 和 MCP 工具 |
| [信息搜索](information-search/README.md) | 知乎搜索、标签匹配和 MCP 工具 |
| [设计档案](frontend-design/README.md) · [历史实现](legacy/README.md) | 早期页面、视觉稿和采集工具源码 |
