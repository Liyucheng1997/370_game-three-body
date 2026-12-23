"""用 Edge TTS（免费）给全部台词配音：python tools/voice.py

需要：pip install edge-tts，以及 PATH 里的 ffmpeg。
改了台词后重跑一次即可：没变的句子会跳过，多余的音频会删除。
--check 只检查源码里的台词是否都有配音，不联网。
"""
import asyncio, hashlib, json, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'assets' / 'voice'

# 角色：音色、语速、音高（尽量少改音高，改多了又会像机器）
ROLES = {
    '秦始皇': ('zh-CN-YunjianNeural', -16, -12),
    '周文王': ('zh-CN-YunjianNeural', -5, -2),
    '牛顿': ('zh-CN-YunyangNeural', -2, 0),
    '冯·诺伊曼': ('zh-CN-YunxiNeural', 0, -3),
    '族人': ('zh-CN-XiaoyiNeural', 0, 0),
    '阿衡': ('zh-CN-YunxiNeural', -4, 0),
    '': ('zh-CN-XiaoxiaoNeural', -8, -2),  # 旁白
}
MAX_LOST = 25  # “还有 N 个人”逐个数字生成，须不小于族人总数

# (角色, 字幕原文, 可选：rate / pitch 相对角色的增减，tts 实际念的文字)
Q, W, N, V, F, H, S = '秦始皇', '周文王', '牛顿', '冯·诺伊曼', '族人', '阿衡', ''
PLAIN = [
    (W, '你醒了。我是周文王，一直在研究太阳运行的规律。'),
    (W, '看到天边那颗明亮的飞星了吗？飞星出现，说明太阳正在远离我们。这是乱纪元。'),
    (W, '但我已经推算出来了：恒纪元马上就要到来。跟我回村庄，族人们都在等太阳。'),
    (W, '看！太阳按时升起来了。恒纪元！我的推算没有错！', dict(rate=8, pitch=4)),
    (F, '恒纪元来了！大家快出来干活！', dict(rate=6, pitch=4)),
    (W, '你还不知道吧：在乱纪元来临时，我们能把身体里的水全部排出去，变成一张干燥的纤维卷。'),
    (W, '纤维卷存放在那座干仓里，就能熬过酷热和严寒。', dict(tts='纤维卷存放在那座甘仓里，就能熬过酷热和严寒。')),
    (W, '等恒纪元来了，再把它们投进湖里浸泡，族人就会重新活过来。文明就是这样一次次熬过灾难的。'),
    (W, '不……太阳怎么停住了？它……它在变大！', dict(rate=6, pitch=5)),
    (W, '我推算错了！快！快下令脱水！', dict(rate=16, pitch=8)),
    (F, '好热……我们要被烤焦了……', dict(rate=-14, pitch=-3)),
    (W, '脱水！全体脱水！把纤维卷收进干仓！', dict(rate=14, pitch=8, tts='脱水！全体脱水！把纤维卷收进甘仓！')),
    (W, '我也要脱水了……记得把我放进干仓……', dict(rate=-12, pitch=-3, tts='我也要脱水了……记得把我放进甘仓……')),
    (S, '恒纪元的阳光照在你干瘪的身体上。你被浸湿，慢慢舒展开来……'),
    (S, '酷热超出了身体的极限，你本能地脱水了。'),
    (S, '严寒冻僵了你的身体，你本能地脱水了。'),
]
for who in (W, F):  # 周文王没活下来时，结尾由族人来说
    PLAIN += [(who, f'复苏了……可还有 {n} 个人再也回不来了。', dict(rate=-8, tts=f'复苏了……可还有{"两" if n == 2 else n}个人，再也回不来了。')) for n in range(1, MAX_LOST + 1)]
    PLAIN += [
        (who, '所有人都复苏了。又一轮文明开始了。'),
        (who, '我还是算不准太阳。这个世界的太阳，好像根本没有规律。', dict(rate=-5)),
        (who, '听说东方有位君主叫秦始皇，他统一了大地，召集了牛顿、冯·诺伊曼这些学者，要用他的军队来计算太阳的运行。'),
        (who, '去看看吧。也许他能做到我做不到的事。', dict(rate=-4)),
    ]
QIN = [
    (Q, '朕听说，你们能算出太阳的运行。'),
    (N, '陛下，我已经找到了天体运动的规律，写成了微分方程。可要解出它，需要海量的计算。'),
    (V, '计算可以交给人来完成。陛下，请给我三名士兵，我演示给您看。'),
    (Q, '准。'),
    (V, '每个士兵手里有一面黑旗、一面白旗。黑旗代表 1，白旗代表 0。', dict(tts='每个士兵手里有一面黑旗、一面白旗。黑旗代表一，白旗代表零。')),
    (V, '左右两人是入口，前面那人是出口。出口只看两个入口的旗，按规矩举旗——这就是一个"门"。'),
    (V, '与门：两个入口都举黑旗，出口才举黑旗。'),
    (V, '或门：只要有一个入口举黑旗，出口就举黑旗。'),
    (V, '异或门：两个入口旗色不同，出口才举黑旗。'),
    (V, '与非门：把与门的结果反过来。只用它，就能拼出任何一种计算。'),
    (V, '把千千万万个这样的门组合起来，就是一台计算机。'),
    (Q, '朕给你三千万人。组阵！', dict(rate=5, pitch=2)),
    (V, '正中央是中央处理器：左边是运算器，右边是控制器。'),
    (V, '环绕它的是系统总线，由轻骑兵在各部件之间传递信号。'),
    (V, '两侧的方阵是内存，最外面一圈是外存。金字塔脚下那片，是显示阵列。'),
    (V, '陛下，计算机组装完毕，请下令启动。'),
    (Q, '计算机——启动！', dict(rate=2, pitch=4)),
    (N, '看，它在一步步求解三颗太阳的运动！', dict(rate=6, pitch=4)),
    (V, '每一秒，三千万人都在完成上万次运算。这是三体世界有史以来最强大的计算机。'),
    (N, '结果出来了！未来将是一段漫长的恒纪元！', dict(rate=8, pitch=5)),
    (Q, '好！大秦的基业，将万世不衰。', dict(rate=3, pitch=2)),
    (V, '等等……天上那是什么？三颗……飞星？', dict(rate=-4, pitch=3)),
    (N, '不可能！计算里根本没有这种情况……', dict(rate=10, pitch=5)),
    (S, '三颗太阳的引力叠加在一起，大地上的一切都失去了重量……'),
]
OBSERVER = [
    (S, '你眼前一黑，栽倒在地……'),
    (H, '我是阿衡，替大家守着观天台。右边那条曲线是我推演的气温，色带越宽，越靠不住。'),
    (H, '到台上对准太阳多记几笔，推演就会准起来。曲线碰到红区或蓝区之前，记得喊大家进屋。'),
    (H, '屋里也要靠储备撑着：酷热耗水，严寒耗柴。缺什么，你就让人去干什么。'),
]
SCENES = {'plain': PLAIN, 'qin': QIN, 'observer': OBSERVER}
FILTER = ('silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.03,areverse,'
          'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.12,areverse,'
          'acompressor=threshold=-24dB:ratio=4:attack=2:release=60:makeup=4,alimiter=limit=0.5:level=0,'  # 先压住瞬时峰值，短句响度才拉得齐
          'loudnorm=I=-18:TP=-2:LRA=11')


def jobs():
    for scene, lines in SCENES.items():
        for who, text, *o in lines:
            o = o[0] if o else {}
            voice, r, p = ROLES[who]
            spec = (o.get('tts', text), voice, f"{r + o.get('rate', 0):+d}%", f"{p + o.get('pitch', 0):+d}Hz")
            yield scene, f'{who}|{text}', hashlib.sha1('|'.join((*spec, FILTER)).encode()).hexdigest()[:12] + '.mp3', spec


async def make(sem, name, spec):
    import edge_tts
    path = OUT / name
    if path.exists():
        return
    text, voice, rate, pitch = spec
    async with sem:
        for attempt in range(4):
            try:
                raw = b''.join([c['data'] async for c in edge_tts.Communicate(text, voice, rate=rate, pitch=pitch).stream() if c['type'] == 'audio'])
                break
            except Exception:
                if attempt == 3:
                    raise
                await asyncio.sleep(1.5 * (attempt + 1))
        tmp = path.with_suffix('.tmp')
        pr = await asyncio.create_subprocess_exec('ffmpeg', '-v', 'error', '-y', '-i', '-', '-af', FILTER, '-ac', '1', '-ar', '24000', '-b:a', '64k', '-f', 'mp3', str(tmp), stdin=asyncio.subprocess.PIPE)
        await pr.communicate(raw)
        if pr.returncode:
            raise RuntimeError(f'ffmpeg 失败：{text}')
        tmp.replace(path)
        print('✓', voice, text, flush=True)


def check():
    """源码里传给台词函数的字符串，必须都能在台词表里找到"""
    keys = {k.split('|', 1)[1] for _, k, _, _ in jobs()}
    miss = []
    for f in sorted((ROOT / 'src' / 'scenes').glob('*.js')):
        for line in f.read_text('utf-8').splitlines():
            if not re.search(r"UI\.say\(|\b(talk|say|say[QNV])\(|\bsay: '", line):
                continue
            # 单引号字符串里以句末标点收尾的就是台词
            for s in re.findall(r"'([^'<>]*[。！？…])'", line):
                if s not in keys:
                    miss.append(f'{f.name}: {s}')
    return miss


async def main():
    OUT.mkdir(parents=True, exist_ok=True)
    all_jobs, sem = list(jobs()), asyncio.Semaphore(8)
    await asyncio.gather(*(make(sem, n, s) for n, s in {n: s for _, _, n, s in all_jobs}.items()))
    manifest = {}
    for scene, key, name, _ in all_jobs:
        manifest.setdefault(scene, {})[key] = name
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), 'utf-8')
    keep = {n for _, _, n, _ in all_jobs}
    for f in OUT.glob('*.mp3'):
        if f.name not in keep:
            f.unlink()
    print(f'{len(keep)} 条配音，{sum((OUT / n).stat().st_size for n in keep) / 1e6:.1f} MB')


sys.stdout.reconfigure(encoding='utf-8')
if '--check' not in sys.argv:
    asyncio.run(main())
if missing := check():
    sys.exit('以下台词没有配音：\n' + '\n'.join(missing))
print('源码里的台词都有配音')
