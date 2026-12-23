# 三体 · 虚拟现实游戏（Three.js）

纯程序化建模 + 实时合成音效：没有任何外部模型、贴图或音效文件，都在载入时现场生成。唯一的预制素材是角色配音，由 Edge TTS 合成。

## 运行

```bash
npm install
npm start
```

浏览器打开 http://localhost:5173 。建议使用独立显卡；配置较低时在标题页取消“高画质”。

## 三种玩法

- **第一章 · 乱纪元**：恒纪元里先做好准备（汲水浸衣、加固仓门、登台观测，各有实际收益），巨日来临时下令脱水、搬运纤维卷，熬过长夜后浸泡复苏，最后按存活人数评级。
- **第二章 · 人列计算机**：逻辑门演示、组阵、显示阵列实时描绘三体轨道、三日凌空。
- **观天者（生存模式，原创）**：天上三颗太阳由真实引力数值积分驱动，气温由距离算出，每局都不同。在观天台上对准太阳记录方位，推演曲线的误差带就会收窄；据此决定何时召回族人、优先采集什么，目标撑过 20 天。

## 操作

| 按键 | 作用 |
| --- | --- |
| `W A S D` / `Shift` / `C` / `空格` | 移动 / 奔跑（耗体力）/ 下蹲 / 跳跃（有对白时为跳过） |
| `E` | 交互、长按劳作、拾取 |
| `F` `X` `R` | 第一章：下令脱水、自身脱水、下令浸泡；观天者：`F` 召回 / 放出族人 |
| `1` `2` `3` | 观天者：切换优先分工 |

## 结构

- `src/core/engine.js` 渲染管线：HDR、接触阴影、空气透视、体积光、沙尘、泛光、AgX 调色
- `src/core/pbr.js` GPU 烘焙的 PBR 材质库（沙、龟裂泥、岩石、夯土、木、茅草、青铜、麻布、札甲、皮肤……）
- `src/core/input.js` 第一人称身体：惯性、坡度、体力、跳跃下蹲、步伐镜头
- `src/core/voice.js` 角色配音播放；台词表与音色在 `tools/voice.py`，改台词后运行 `python tools/voice.py` 重新生成 `assets/voice`（需要 `pip install edge-tts` 和 ffmpeg）
- `src/models/sculpt.js` SDF 雕刻器（窄带 Surface Nets），`anatomy.js` / `humanoid.js` 用它生成头、手、衣着并绑定骨骼
- `src/models/structures.js` 建筑与道具，`src/world/scatter.js` 岩石、枯草、枯树、脚印
- `src/world/sky.js` 大气散射（最多三颗太阳）、云、银河与环境光
- `src/world/almanac.js` 三星一行星数值积分与气温模型，`src/scenes/observer.js` 观天者

开发调试：访问 `http://localhost:5173/?debug` 会加载 `src/debug.js`（逐帧推进、跳转剧情；`__observer()` 可让自动玩家跑一局检查平衡）。
