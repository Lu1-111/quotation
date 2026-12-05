# 可知星域

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="star-atlas/shots/noosphere-flight-cover.png">
  <img src="star-atlas/shots/noosphere-orbit.webp" width="1280" height="540" alt="读过的世界，有了坐标。网页实拍的熔岩星球浮在蓝紫星云中，微光沿轨道绕行。">
</picture>

**把知乎阅读足迹变成一张能飞进去的三维星图。**

[**下载 Windows 客户端**](https://github.com/Lu1-111/quotation/releases/latest) · [浏览器启动](#在浏览器中启动) · [探索手册](star-atlas/PLANET_EXPLORATION_GUIDE.md)

## 星域飞行日志

**「PPO 到 GRPO」是一颗熔岩星球。** 靠近它，右侧会展开知识摘要、阅读日期和知乎原文。点一下 **跃迁**，它就成了下一篇阅读的出发点。

![飞近 PPO 到 GRPO，行星右侧显示知识摘要、出处和跃迁按钮](star-atlas/shots/planet-inspection.webp)

| 环游一片星域 | 寻找下一站 |
| --- | --- |
| ![人工智能星域，主恒星照亮六颗知识星球](star-atlas/shots/knowledge-atlas.webp) | ![星域选择面板，展示五片知识星域](star-atlas/shots/sector-picker.webp) |
| 拖动视角绕主恒星飞行，点击行星回到读过的知识点。 | 切换到认知心理学或物理学星域，也可以选一个新主题开拓。 |

**你读到哪里，星图就长到哪里。** 跃迁会带你寻找相关的知乎文章。阅读时，前置概念化作可点开的卫星。在开拓星域，每点亮一颗新星球，就拨开一片迷雾。积累了足够多的星球后，打开 **星史**，沿着它们重走这段阅读旅程。

<details>
<summary>查看实拍的网页入口</summary>

![可知星域网页入口，点击液态星球进入三维星图](star-atlas/shots/noosphere-cover.webp)

</details>

*以上网页实拍使用内置演示数据。*

## 登上星图

**Windows x64**　下载并运行安装包，再从开始菜单打开 **可知星域桌面客户端**。[查看发布页](https://github.com/Lu1-111/quotation/releases/latest)

### 在浏览器中启动

安装 Node.js 24 或更高版本，在仓库根目录运行。

```bash
cd star-atlas
npm ci
npm start
```

打开 [可知星域首页](http://127.0.0.1:3300/)。选择 **使用演示数据体验**，或用知乎 App 扫码导入自己的阅读足迹，再点击封面的星球。[数据工作台](http://127.0.0.1:3300/workbench)可以查看同步状态和星球库。为评审准备默认 DeepSeek 服务时，请参照 [星图服务端配置](star-atlas/README.md#环境变量配置)。

## 项目地图

| 模块 | 内容 |
| --- | --- |
| [知识星图](star-atlas/README.md) | 三维渲染、阅读足迹提炼和数据工作台 |
| [桌面客户端](desktop-client/README.md) | Electron 客户端和 Windows 打包 |
| [智能体](agent/README.md) | 问答、工作台和正式星图入口 |
| [数据采集](data-collection-service/README.md) · [信息搜索](information-search/README.md) | 本机采集、知乎搜索、API 和 MCP |
| [设计档案](frontend-design/README.md) · [历史实现](legacy/README.md) | 早期页面、视觉稿和采集工具 |
