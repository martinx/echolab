#!/usr/bin/env python3
"""Build structured JSON datasets (videos, slices, segments, idioms & vocabulary)
for EchoLab Shadowing Studio from downloaded transcripts.

Supports:
1. Lex Fridman official HTML transcript (`raw.html`)
2. Standard WebVTT (`.vtt`) subtitles exported by yt-dlp
"""
import collections
import html
import json
import os
import re
import sys

# Curated high-value idioms, phrasal verbs, and spoken engineering expressions
# (specifically targeting phrases native speakers drop casually that trip up non-native engineers)
EXPRESSION_LEXICON = [
    # --- Idioms & Casual Native Expressions ---
    ("choke point", "idiom", "核心咽喉 / 必经瓶颈点", "a narrow point where all traffic or work must pass through"),
    ("state-of-the-art", "tech", "当时业界最前沿 / 最强方案", "the most advanced version currently available"),
    ("amenable to", "idiom", "适合于 / 易于接受某种处理", "open to or well-suited for something"),
    ("selects for", "idiom", "自然筛选出 / 倾向于偏好", "tends to favor or attract a specific trait"),
    ("under the hood", "idiom", "底层原理 / 内部实现", "how a system actually works internally"),
    ("trade-off", "tech", "权衡取舍", "giving up one benefit to gain another"),
    ("trade off", "tech", "权衡取舍", "giving up one benefit to gain another"),
    ("in hindsight", "idiom", "事后复盘来看", "looking back after knowing the outcome"),
    ("out of the box", "idiom", "开箱即用", "working immediately without extra setup"),
    ("rabbit hole", "idiom", "越挖越深的坑 / 无底洞", "a complex side topic that pulls you deeper and deeper"),
    ("hill climb", "idiom", "持续爬坡调优 / 迭代优化", "iteratively making small improvements toward a higher score"),
    ("form factor", "tech", "产品形态 / 交互载体", "the physical or interface shape of a tool (CLI vs IDE vs chat)"),
    ("late adopter", "idiom", "较晚才采用新工具的人", "someone who waits before switching to a new technology"),
    ("early adopter", "idiom", "早期尝鲜者", "someone who adopts a new technology right away"),
    ("bite the bullet", "idiom", "硬着头皮去做", "accept a difficult or unpleasant task and get it done"),
    ("on the fly", "idiom", "动态实时地 / 临时顺手", "done dynamically while something is already running"),
    ("boil down to", "phrasal", "归结为 / 核心就是", "reduce to the single most essential point"),
    ("human in the loop", "tech", "人在回路中（人工把关）", "keeping a person involved to review or approve actions"),
    ("agi-pilled", "slang", "深信 AGI 很快到来（硅谷梗）", "strongly convinced that AGI is arriving soon"),
    ("unhobble", "slang", "解除束缚 / 释放模型原本能力", "remove artificial constraints holding a model back"),
    ("vibes", "slang", "主观体感 / 凭感觉判断", "subjective impression rather than measured metrics"),
    ("quote-unquote", "idiom", "所谓的（口语打引号）", "spoken way to put quotation marks around a term"),
    ("zoom out", "phrasal", "拉远视角 / 看全局", "step back to look at the big picture"),
    ("zoom in", "phrasal", "拉近细看 / 深入细节", "focus closely on one specific detail"),
    ("all walks of life", "idiom", "各行各业的人", "people from many different backgrounds"),
    ("lead us astray", "idiom", "把我们引入歧途", "cause someone to make wrong conclusions"),
    ("take a tangent", "idiom", "稍微跑个题 / 岔开聊一下", "briefly move onto a related side topic"),
    ("for the sake of", "idiom", "为了……起见", "for the purpose of"),
    ("at any given moment", "idiom", "在任意时刻", "at any particular point in time"),
    ("a whole bunch of", "idiom", "一大堆 / 很多", "a large number of (very common in US speech)"),
    ("makes sense", "idiom", "说得通 / 有道理", "is logical and understandable"),
    ("good catch", "idiom", "抓得好（发现了一个好问题）", "praise for spotting a subtle bug or mistake"),
    ("in the weeds", "idiom", "陷在过细的细节里", "too deep in low-level details"),
    ("low-hanging fruit", "idiom", "最容易先拿下的收益", "easy wins that require little effort"),
    ("push back", "phrasal", "提出反对 / 顶回去", "challenge or resist a proposal"),
    ("double down", "phrasal", "加倍投入 / 坚定押注", "commit even more strongly to a direction"),
    ("bottlenecked on", "tech", "受限于 / 卡在某个瓶颈上", "slowed down because of one limiting factor"),
    ("bottleneck", "tech", "瓶颈", "the slowest component limiting overall throughput"),
    ("edge case", "tech", "边界场景 / 极端情况", "an unusual or extreme input condition"),
    ("feedback loop", "tech", "反馈闭环", "output of a step feeds back to guide the next step"),
    ("context window", "tech", "上下文窗口", "maximum tokens a model can attend to at once"),
    ("compaction", "tech", "上下文压缩整理", "summarizing/shrinking conversation history to save context"),
    ("prompt injection", "tech", "提示词注入攻击", "untrusted input tricking an LLM into unintended actions"),
    ("post-training", "tech", "后训练（RLHF / 对齐微调）", "training after pre-training to align behavior"),
    ("pre-training", "tech", "预训练", "initial large-scale training of a base model"),
    ("loss curves", "tech", "损失函数下降曲线", "training error plots tracked over compute steps"),
    ("harness", "tech", "代理运行框架 / 脚手架", "the wrapper tooling, loop, and tools around a model"),
    ("sub-agent", "tech", "子代理", "a secondary agent spawned to handle a focused subtask"),
    ("sub-agents", "tech", "子代理（复数）", "secondary agents spawned for parallel subtasks"),
    ("evals", "tech", "自动化评测集", "automated test suites measuring model/system quality"),
    ("distributed system", "tech", "分布式系统", "multiple networked nodes coordinating as one service"),
    ("distributed systems", "tech", "分布式系统", "multiple networked nodes coordinating as one service"),
    # --- High-Frequency Phrasal Verbs ---
    ("figure out", "phrasal", "搞明白 / 想出办法 / 定位出", "solve, understand, or discover through effort"),
    ("end up", "phrasal", "最终变成 / 结果落得", "eventually reach a state or outcome"),
    ("keep up", "phrasal", "跟上进度 / 不掉队", "stay current with fast-moving changes"),
    ("come up with", "phrasal", "想出（方案/点子）", "invent or produce an idea or solution"),
    ("break down", "phrasal", "拆解 / 分解", "divide a complex problem into smaller parts"),
    ("scale up", "phrasal", "扩大规模 / 纵向扩容", "increase capacity or size of a system"),
    ("scale out", "phrasal", "水平扩展（加机器）", "add more parallel nodes to handle load"),
    ("set up", "phrasal", "搭建 / 配置好", "configure and prepare a system or environment"),
    ("walk through", "phrasal", "从头走一遍 / 逐步讲解", "explain step by step"),
    ("take me through", "phrasal", "带我完整走一遍", "walk someone step by step through a process"),
    ("narrow down", "phrasal", "缩小排查范围", "reduce possibilities to find the root cause"),
    ("rule out", "phrasal", "排除某个可能", "confirm something is not the cause"),
    ("fall back to", "phrasal", "降级回退到", "switch to a backup path when primary fails"),
    ("spin up", "phrasal", "快速拉起（实例/服务）", "quickly launch a server, container, or agent"),
    ("point out", "phrasal", "指出 / 点明", "draw attention to a specific fact"),
    ("pick up", "phrasal", "学会 / 接手 / 捕捉到", "learn quickly or detect a signal"),
    ("work through", "phrasal", "一步步啃下来 / 解决", "methodically deal with a problem"),
    ("get in there", "phrasal", "亲自下场介入", "step in hands-on to inspect or fix"),
    ("go back and forth", "phrasal", "来回交互 / 反复讨论", "exchange messages or iterations repeatedly"),
    ("turn out", "phrasal", "结果发现 / 事实证明", "prove to be the case unexpectedly"),
    ("turns out", "phrasal", "结果发现 / 事实证明", "proves to be the case unexpectedly"),
    ("look back", "phrasal", "回头看 / 复盘过去", "reflect on past events"),
    ("moving away from", "phrasal", "逐渐脱离 / 转向远离", "shifting away from an older approach"),
    ("brought up", "phrasal", "主动提起（话题）", "introduced a topic into the conversation"),
    ("watch out for", "phrasal", "留意提防", "stay alert for a potential problem"),
    ("attribute", "tech", "归因 / 准确统计归属", "credit or assign an effect to its cause"),
    ("over-eager", "idiom", "过于积极（甚至乱改多余东西）", "too eager to act beyond what was asked"),
    ("overeager", "idiom", "过于积极（甚至乱改多余东西）", "too eager to act beyond what was asked"),
    # --- Expanded Everyday & Software Engineering Spoken Idioms ---
    ("baked in", "idiom", "原生内置 / 写死在底层里", "permanently built into a system or design"),
    ("bake in", "phrasal", "写死内置到系统里", "build something permanently into a foundation"),
    ("from scratch", "idiom", "从零开始 / 白手起家", "starting from the very beginning with nothing pre-built"),
    ("from the ground up", "idiom", "从底层彻底搭建", "designed and built completely from the foundational layer"),
    ("at the end of the day", "idiom", "归根结底 / 说到底", "ultimately, when everything is considered"),
    ("in terms of", "idiom", "就……而言 / 从……角度看", "with regard to a particular aspect"),
    ("as opposed to", "idiom", "而不是 / 相对于", "in contrast with rather than"),
    ("on top of that", "idiom", "除此之外 / 更重要的是", "in addition to what was already mentioned"),
    ("fair enough", "idiom", "有道理 / 站得住脚", "reasonable and acceptable point"),
    ("take for granted", "idiom", "习以为常 / 视为理所当然", "fail to appreciate because it seems automatic"),
    ("taken for granted", "idiom", "被视为理所当然", "assumed without questioning or appreciating"),
    ("get rid of", "phrasal", "摆脱 / 彻底去掉", "remove or eliminate completely"),
    ("pay off", "phrasal", "获得回报 / 见效", "yield good results after sustained effort"),
    ("paid off", "phrasal", "收到回报 / 奏效了", "yielded good results after effort"),
    ("pan out", "phrasal", "最终奏效 / 如愿展开", "turn out well in the end"),
    ("ramp up", "phrasal", "快速上手 / 逐步起量", "increase speed, familiarity, or output quickly"),
    ("drill down", "phrasal", "层层深挖细节", "inspect finer details beneath a high-level view"),
    ("lean into", "phrasal", "顺势拥抱并放大", "embrace and double down on a strength or trend"),
    ("cut corners", "idiom", "偷工减料 / 走捷径", "do something cheaply at the expense of quality"),
    ("cutting edge", "idiom", "业界最前沿", "the most advanced stage of technology"),
    ("bleeding edge", "idiom", "极度前沿但尚未稳定", "so new it still carries rough edges or risk"),
    ("iron out", "phrasal", "打磨解决残余小问题", "resolve minor remaining issues or rough edges"),
    ("wrap your head around", "idiom", "彻底理解消化（复杂概念）", "fully comprehend something complex"),
    ("wrap up", "phrasal", "收尾结束", "bring a task or conversation to a close"),
    ("step back", "phrasal", "退一步看全局", "pause to get a broader perspective"),
    ("step up", "phrasal", "挺身而出 / 迈上新台阶", "take on greater responsibility or level up"),
    ("roll out", "phrasal", "灰度推广 / 逐步发布", "launch a feature or system gradually"),
    ("roll back", "phrasal", "回滚到上一版本", "revert to a prior stable version"),
    ("hook into", "phrasal", "接入 / 挂钩到某个机制", "connect custom code into an existing lifecycle"),
    ("off the shelf", "idiom", "现成即用的（非定制）", "ready-made standard component rather than custom"),
    ("at scale", "tech", "在大规模生产环境下", "operating reliably under heavy load or size"),
    ("mental model", "tech", "心智模型 / 底层认知框架", "internal understanding of how a system works"),
    ("first principles", "tech", "第一性原理（回归本质推演）", "reasoning up from fundamental truths rather than analogy"),
    ("move the needle", "idiom", "真正带来实质性改变", "make a noticeable, meaningful impact"),
    ("silver bullet", "idiom", "万能灵药（通常用于否定）", "a simple magical solution to a complex problem"),
    ("sweet spot", "idiom", "最佳平衡点 / 甜点区间", "the ideal combination of trade-offs"),
    ("rule of thumb", "idiom", "经验法则", "a practical approximate guideline"),
    ("up and running", "idiom", "顺利跑起来 / 上线运行", "installed, configured, and working smoothly"),
    ("game changer", "idiom", "颠覆局面的关键变化", "something that fundamentally shifts how things are done"),
    ("deep dive", "tech", "深度剖析 / 钻研", "thorough technical examination of a topic"),
    ("user land", "tech", "用户态 / 应用层（非内核写死）", "higher-level user/plugin space outside the core runtime"),
    ("vibe coding", "slang", "凭感觉让 AI 写代码（不深究底层）", "generating code via AI prompts based on rough feel"),
    ("technical debt", "tech", "技术债", "future rework cost from quick short-term shortcuts"),
    ("tech debt", "tech", "技术债", "future rework cost from quick short-term shortcuts"),
    ("side effect", "tech", "副作用（非预期状态变更）", "state change outside a function's direct return value"),
    ("source of truth", "tech", "唯一可信数据源", "the authoritative place where canonical data lives"),
    ("breaking change", "tech", "破坏性变更（不向后兼容）", "an update that breaks existing callers or configs"),
    ("backwards compatible", "tech", "向后兼容", "newer version still works with older clients/data"),
    ("catch up", "phrasal", "追赶上来 / 补齐差距", "reach the same level as others"),
    ("buy into", "phrasal", "认同并接受（某个理念）", "accept and believe in an idea or philosophy"),
    ("double-edged sword", "idiom", "双刃剑", "something with both strong benefits and serious risks"),
    ("sanity check", "tech", "合理性快速核验", "quick basic test to ensure logic isn't obviously broken"),
    ("ballpark", "idiom", "大致估算范围", "a rough numerical estimate"),
    ("day to day", "idiom", "日常工作中的", "occurring as part of normal daily routine"),
    ("long story short", "idiom", "长话短说", "skipping details to jump straight to the conclusion"),
    ("open source", "tech", "开源", "software whose source code is publicly available"),
    ("spin off", "phrasal", "拆分独立出来", "separate into an independent product or entity"),
    ("hand-wavy", "slang", "含糊其辞 / 没讲清底层细节", "vague explanation skipping rigorous details"),
]

# Deduplicate longest-first for clean regex matching
EXPRESSION_LEXICON.sort(key=lambda x: -len(x[0]))


def clean_text(s: str) -> str:
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def ts_to_sec(ts: str) -> int:
    parts = [int(p) for p in ts.split(":")]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    return parts[0]


def sec_to_ts(sec: int) -> str:
    h, rem = divmod(max(0, int(sec)), 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def split_into_sentences(text: str, start: int, end: int):
    """Split long monologue paragraphs into ~5-15 second practice sentences with interpolated timestamps."""
    dur = max(2, end - start)
    # Keep short segments intact
    if dur <= 14 or len(text) <= 150:
        return [(start, end, text)]

    # Split on sentence boundaries (. ! ?) followed by space
    raw_sents = re.split(r'(?<=[.!?])\s+', text)
    # Merge tiny fragments (< 45 chars) with neighbor so every practice item feels natural
    merged = []
    buf = ""
    for s in raw_sents:
        if not buf:
            buf = s
        elif len(buf) < 55 or len(s) < 35:
            buf = buf + " " + s
        else:
            merged.append(buf)
            buf = s
    if buf:
        merged.append(buf)

    if len(merged) == 1:
        return [(start, end, text)]

    total_chars = sum(len(x) for x in merged) or 1
    out = []
    cur = float(start)
    for i, s in enumerate(merged):
        frac = len(s) / total_chars
        nxt = float(end) if i == len(merged) - 1 else cur + dur * frac
        out.append((int(round(cur)), max(int(round(cur)) + 1, int(round(nxt))), s))
        cur = nxt
    return out


def parse_lex_html(raw_path: str, video_id: str, title: str, speakers: str, accent: str):
    raw = open(raw_path, encoding="utf-8", errors="ignore").read()
    token_re = re.compile(
        r'<h2[^>]*>.*?<span[^>]*>(.*?)</span>.*?</h2>'
        r'|<div class="ts-segment">\s*'
        r'<span class="ts-name">(.*?)</span>\s*'
        r'<span class="ts-timestamp"><a href="([^"]+)">\(([^)]+)\)</a>\s*</span>\s*'
        r'<span class="ts-text">(.*?)</span>\s*</div>',
        re.S,
    )

    raw_items = []
    cur_chapter = "Introduction"
    for m in token_re.finditer(raw):
        if m.group(1) is not None:
            cur_chapter = clean_text(m.group(1))
        else:
            raw_items.append({
                "chapter": cur_chapter,
                "speaker": clean_text(m.group(2)),
                "start": ts_to_sec(clean_text(m.group(4))),
                "text": clean_text(m.group(5)),
            })

    # Compute end times from next segment start
    segments = []
    seg_id = 0
    for idx, item in enumerate(raw_items):
        nxt_start = raw_items[idx + 1]["start"] if idx + 1 < len(raw_items) else item["start"] + 25
        end = max(item["start"] + 2, nxt_start)
        for s_start, s_end, s_text in split_into_sentences(item["text"], item["start"], end):
            segments.append({
                "id": f"s{seg_id:04d}",
                "chapter": item["chapter"],
                "speaker": item["speaker"],
                "start": s_start,
                "end": s_end,
                "ts": sec_to_ts(s_start),
                "text": s_text,
                "expressions": [],
            })
            seg_id += 1

    # Match curated idioms/phrasal verbs/engineering expressions across all segments
    expr_stats = collections.OrderedDict()
    compiled = [
        (term, cat, zh, en, re.compile(r"\b" + re.escape(term) + r"\b", re.I))
        for term, cat, zh, en in EXPRESSION_LEXICON
    ]

    for seg in segments:
        found_terms = []
        for term, cat, zh, en, rx in compiled:
            if rx.search(seg["text"]):
                found_terms.append(term)
                if term not in expr_stats:
                    expr_stats[term] = {
                        "term": term,
                        "category": cat,
                        "zh": zh,
                        "en": en,
                        "count": 0,
                        "occurrences": [],
                    }
                expr_stats[term]["count"] += 1
                expr_stats[term]["occurrences"].append({
                    "segId": seg["id"],
                    "ts": seg["ts"],
                    "start": seg["start"],
                    "speaker": seg["speaker"],
                    "chapter": seg["chapter"],
                    "text": seg["text"],
                })
        seg["expressions"] = found_terms

    # Group segments into ~2-minute slices aligned to chapter boundaries
    slices = []
    slice_idx = 0
    i = 0
    while i < len(segments):
        chap = segments[i]["chapter"]
        sl_start = segments[i]["start"]
        sl_segs = []
        while i < len(segments) and segments[i]["chapter"] == chap:
            sl_segs.append(segments[i]["id"])
            sl_end = segments[i]["end"]
            i += 1
            if sl_end - sl_start >= 115 and len(sl_segs) >= 5:
                break
        # Don't leave tiny 1-2 segment trailing slice in same chapter; merge into previous
        if slices and slices[-1]["chapter"] == chap and len(sl_segs) <= 3 and (segments[i - 1]["end"] - slices[-1]["start"]) <= 180:
            slices[-1]["segmentIds"].extend(sl_segs)
            slices[-1]["end"] = segments[i - 1]["end"]
            slices[-1]["endTs"] = sec_to_ts(slices[-1]["end"])
        else:
            sl_end = segments[i - 1]["end"]
            slices.append({
                "id": f"slice-{slice_idx:02d}",
                "index": slice_idx,
                "chapter": chap,
                "start": sl_start,
                "end": sl_end,
                "startTs": sec_to_ts(sl_start),
                "endTs": sec_to_ts(sl_end),
                "durationSec": sl_end - sl_start,
                "segmentIds": sl_segs,
            })
            slice_idx += 1

    expressions_list = sorted(expr_stats.values(), key=lambda x: (-x["count"], x["term"]))
    total_dur = segments[-1]["end"] if segments else 0

    dataset = {
        "id": video_id,
        "youtubeId": video_id,
        "title": title,
        "speakers": speakers,
        "accent": accent,
        "durationSec": total_dur,
        "durationTs": sec_to_ts(total_dur),
        "segmentCount": len(segments),
        "sliceCount": len(slices),
        "expressionCount": len(expressions_list),
        "slices": slices,
        "segments": segments,
        "expressions": expressions_list,
    }
    return dataset


def main():
    studio_dir = os.path.normpath(os.path.join(os.path.dirname(__file__), ".."))
    out_dir = os.path.join(studio_dir, "public", "data")
    os.makedirs(out_dir, exist_ok=True)

    if len(sys.argv) < 3:
        print(
            "Usage: python3 scripts/build_dataset.py <raw_transcript.html> <youtube_video_id> [title] [speakers]",
            file=sys.stderr,
        )
        sys.exit(1)

    raw_html = sys.argv[1]
    video_id = sys.argv[2]
    title = sys.argv[3] if len(sys.argv) > 3 else f"Podcast Episode ({video_id})"
    speakers = sys.argv[4] if len(sys.argv) > 4 else "Host, Guest"

    if not os.path.exists(raw_html):
        print("Missing source transcript:", raw_html, file=sys.stderr)
        sys.exit(1)

    ds = parse_lex_html(
        raw_html,
        video_id=video_id,
        title=title,
        speakers=speakers,
        accent="US Tech",
    )

    out_video = os.path.join(out_dir, f"{ds['id']}.json")
    with open(out_video, "w", encoding="utf-8") as f:
        json.dump(ds, f, ensure_ascii=False, indent=2)

    catalog = {
        "videos": [
            {
                "id": ds["id"],
                "youtubeId": ds["youtubeId"],
                "title": ds["title"],
                "speakers": ds["speakers"],
                "accent": ds["accent"],
                "durationTs": ds["durationTs"],
                "sliceCount": ds["sliceCount"],
                "segmentCount": ds["segmentCount"],
                "expressionCount": ds["expressionCount"],
                "tags": ["AI Agents", "Platform Engineering", "Distributed Systems", "US English"],
                "recommendedStartSlice": 2,
            }
        ]
    }
    out_cat = os.path.join(out_dir, "videos.json")
    with open(out_cat, "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)

    print(
        f"Built dataset {ds['id']}: {ds['sliceCount']} slices, "
        f"{ds['segmentCount']} sentences, {ds['expressionCount']} matched idioms/expressions"
    )
    for sl in ds["slices"][:8]:
        print(f"  {sl['id']} [{sl['startTs']}–{sl['endTs']}] ({len(sl['segmentIds'])} sents) {sl['chapter']}")


if __name__ == "__main__":
    main()
