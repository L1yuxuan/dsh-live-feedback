"""Render the privacy-safe feature illustration used by README and dsh-market.

Development-only helper: requires Pillow and the Microsoft YaHei fonts that
ship with Windows. No screenshot, account data, or live conversation is read.
"""
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "demo-live-feedback.png"
ICON = ROOT / "assets" / "icon-256.png"
S = 2
W, H = 1600, 1180


def n(v):
    return int(round(v * S))


def font(size, weight="regular"):
    names = {"regular": "msyh.ttc", "bold": "msyhbd.ttc", "mono": "consola.ttf"}
    return ImageFont.truetype(str(Path("C:/Windows/Fonts") / names[weight]), n(size))


def rr(d, box, radius, fill=None, outline=None, width=1):
    d.rounded_rectangle(tuple(n(v) for v in box), radius=n(radius), fill=fill,
                        outline=outline, width=n(width))


def text(d, x, y, value, f, fill, anchor="la"):
    d.text((n(x), n(y)), value, font=f, fill=fill, anchor=anchor)


def tw(d, value, f):
    return d.textlength(value, font=f) / S


def sparkle(d, cx, cy, r, fill):
    """Four-point star used for the small live-feedback marker."""
    pts = []
    for i in range(8):
        import math
        angle = math.radians(-90 + i * 45)
        radius = r if i % 2 == 0 else r * 0.27
        pts.append((n(cx + radius * math.cos(angle)), n(cy + radius * math.sin(angle))))
    d.polygon(pts, fill=fill)


def badge(d, x, y, label, fg, bg, outline, f, h=42, pad=18, icon=None, right=None):
    width = tw(d, label, f) + pad * 2 + (22 if icon else 0)
    if right is not None:
        x = right - width
    rr(d, (x, y, x + width, y + h), h / 2, fill=bg, outline=outline, width=1.4)
    tx = x + pad
    if icon == "check":
        # Compact check mark drawn as a stroked polyline, independent of font glyphs.
        cy = y + h / 2
        d.line([(n(tx), n(cy)), (n(tx + 6), n(cy + 6)), (n(tx + 17), n(cy - 7))],
               fill=fg, width=n(2.8), joint="curve")
        tx += 24
    text(d, tx, y + h / 2 - 1, label, f, fg, "lm")
    return width


def build():
    # Plain navy background with restrained teal/amber light, not a photo.
    bg = Image.new("RGB", (n(W), n(H)), "#081120")
    top = (8, 17, 32)
    bottom = (15, 26, 46)
    px = bg.load()
    for yy in range(n(H)):
        t = yy / max(1, n(H) - 1)
        r = int(top[0] + (bottom[0] - top[0]) * t)
        g = int(top[1] + (bottom[1] - top[1]) * t)
        b = int(top[2] + (bottom[2] - top[2]) * t)
        for xx in range(n(W)):
            px[xx, yy] = (r, g, b)
    img = bg.convert("RGBA")

    glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((n(930), n(-250), n(1960), n(630)), fill=(24, 155, 205, 70))
    gd.ellipse((n(-350), n(690), n(770), n(1690)), fill=(255, 142, 80, 42))
    glow = glow.filter(ImageFilter.GaussianBlur(n(150)))
    img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img, "RGBA")

    # Main app-like frame.
    rr(d, (48, 42, 1552, 1084), 36, fill=(12, 21, 38, 244), outline=(48, 70, 101, 235), width=2)
    rr(d, (50, 44, 1550, 123), 35, fill=(17, 29, 50, 235))
    d.rectangle((n(51), n(84), n(1549), n(123)), fill=(17, 29, 50, 235))
    for i, colour in enumerate(["#ff6b6b", "#f7c948", "#39d98a"]):
        d.ellipse((n(81 + i * 29), n(79), n(93 + i * 29), n(91)), fill=colour)
    text(d, 190, 84, "实时反馈演示", font(23, "bold"), "#d9e8fb", "lm")
    text(d, 389, 84, "功能示意图 · 不含真实账号、余额或聊天记录", font(20), "#8099b8", "lm")

    # Brand header.
    icon = Image.open(ICON).convert("RGBA").resize((n(100), n(100)), Image.Resampling.LANCZOS)
    img.alpha_composite(icon, (n(96), n(151)))
    text(d, 220, 152, "dsh-live-feedback", font(51, "bold"), "#f5f9ff")
    text(d, 221, 218, "在原生输入框里，随时接话、及时纠偏、完成后还来告诉你结果",
         font(29), "#9fbcdc")
    badge(d, 0, 162, "v0.4.0 · 功能示意 DEMO", "#ffe0a3", (61, 48, 26, 235),
          (146, 108, 53, 255), font(23, "bold"), h=48, pad=22, right=1488)

    # Feature strip.
    chips = [
        ("原生输入框", "Enter 即时插话", "#8fd8ff", (18, 48, 69, 230), (45, 104, 137, 235)),
        ("独立监督", "继续 / 纠偏 / 叫停", "#ffd183", (57, 43, 22, 230), (123, 89, 43, 235)),
        ("完成后通知", "同卡追加，不丢结果", "#8ef0ce", (15, 57, 53, 230), (42, 120, 103, 235)),
    ]
    x = 145
    for title, sub, fg, bgc, border in chips:
        w = tw(d, title + "  ", font(25, "bold")) + tw(d, sub, font(24)) + 44
        rr(d, (x, 278, x + w, 332), 27, fill=bgc, outline=border, width=1.5)
        text(d, x + 22, 303, title, font(25, "bold"), fg, "lm")
        text(d, x + 22 + tw(d, title + "  ", font(25, "bold")), 304, sub, font(24), "#dbe8f6", "lm")
        x += w + 17

    # A single feedback card, rich enough to explain the whole loop.
    card = (130, 364, 1470, 806)
    # Soft shadow and fine outline.
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(tuple(n(v) for v in (card[0], card[1] + 9, card[2], card[3] + 15)),
                                              radius=n(28), fill=(0, 0, 0, 120))
    shadow = shadow.filter(ImageFilter.GaussianBlur(n(18)))
    img = Image.alpha_composite(img, shadow)
    d = ImageDraw.Draw(img, "RGBA")
    rr(d, card, 28, fill=(15, 33, 58, 248), outline=(48, 89, 129, 245), width=2)
    # Subtle teal accent along the top edge.
    rr(d, (169, 380, 172, 491), 1.5, fill=(95, 213, 195, 210))

    d.ellipse((n(170), n(398), n(192), n(420)), fill="#5ee6b8")
    d.ellipse((n(176), n(404), n(186), n(414)), fill="#a5ffe0")
    text(d, 209, 408, "实时反馈 #2", font(33, "bold"), "#f0f6ff", "lm")
    badge(d, 0, 386, "已纠偏 · 已停旧稿", "#ffd081", (67, 47, 19, 240),
          (139, 101, 41, 255), font(25, "bold"), h=44, pad=20, right=1428)
    badge(d, 0, 386, "追加通知 · 已送达", "#8df0ce", (12, 64, 56, 240),
          (41, 132, 111, 255), font(25, "bold"), h=44, pad=20, icon="check", right=1140)

    # User quote and immediate supervisor response.
    text(d, 170, 469, "你", font(26, "bold"), "#75d9ff")
    text(d, 211, 467, "改一下，不要爬山了，改成海边看日落；写完记得追加通知。", font(31), "#c9dcf0")
    text(d, 170, 528, "收到，改成海边看日落；过时的爬山旧稿已经停下。", font(32), "#f4f8ff")
    text(d, 170, 575, "完成后我会在这里追加通知，把最终结果告诉你。", font(32), "#f4f8ff")

    # Nested completion notice, visibly belonging to the same feedback thread.
    rr(d, (166, 642, 1434, 787), 20, fill=(10, 34, 48, 245), outline=(37, 99, 116, 240), width=1.6)
    rr(d, (181, 665, 185, 765), 2, fill="#4de2bd")
    text(d, 210, 671, "同一线程 · 追加通知", font(26, "bold"), "#91edd1", "lm")
    badge(d, 0, 650, "已送达", "#8df0ce", (13, 71, 62, 235), (42, 134, 113, 255),
          font(23, "bold"), h=40, pad=15, icon="check", right=1407)
    text(d, 210, 715, "最终稿已完成并交付：内容已改为海边看日落，", font(30), "#eaf5ff")
    text(d, 210, 753, "并按你的要求只保留正文。", font(30), "#eaf5ff")

    # Controls that live directly above DSH's native composer.
    fy = 837
    fy2 = fy + 48
    # Keep-hint pill.
    hint = "实时反馈已接管   Enter 即时插话 · Ctrl+Enter 原生排队"
    fhint = font(22, "bold")
    hw = tw(d, hint, fhint) + 62
    rr(d, (145, fy, 145 + hw, fy2), 24, fill=(20, 37, 61, 245), outline=(54, 101, 143, 245), width=1.5)
    sparkle(d, 174, fy + 24, 9, "#8ddcff")
    text(d, 191, fy + 22, hint, fhint, "#c4e0ff", "lm")

    # Right-hand display controls.
    fctl = font(21, "bold")
    rx = 1454
    rec = "反馈记录 · 2 条"
    rw = tw(d, rec, fctl) + 52
    rr(d, (rx - rw, fy, rx, fy2), 24, fill=(16, 34, 58, 240), outline=(55, 99, 140, 235), width=1.4)
    # Magnifier icon.
    d.ellipse((n(rx - rw + 19), n(fy + 14), n(rx - rw + 31), n(fy + 26)), outline="#9bc5f3", width=n(2))
    d.line((n(rx - rw + 29), n(fy + 25), n(rx - rw + 36), n(fy + 32)), fill="#9bc5f3", width=n(2))
    text(d, rx - rw + 42, fy + 22, rec, fctl, "#b6d7fb", "lm")
    rx -= rw + 12

    # Manual controls: 自动·1 | 1 | 2 | 3 | 4 | 5, with 3 highlighted as example.
    labels = ["自动·1", "1", "2", "3", "4", "5"]
    widths = [max(52, tw(d, s, fctl) + 24) for s in labels]
    gw = sum(widths) + 12
    rr(d, (rx - gw, fy, rx, fy2), 24, fill=(16, 34, 58, 240), outline=(55, 99, 140, 235), width=1.4)
    gx = rx - gw + 6
    for i, (lab, ww) in enumerate(zip(labels, widths)):
        if lab == "3":
            rr(d, (gx, fy + 5, gx + ww, fy2 - 5), 18, fill=(37, 91, 137, 245))
            col = "#e8f7ff"
        else:
            col = "#9fb9d6"
        text(d, gx + ww / 2, fy + 22, lab, fctl, col, "mm")
        gx += ww
    rx -= gw + 12

    # Collapse button.
    cl = "▾ 收起"
    # YaHei contains ▾; fall back to a drawn triangle if the font lacks it.
    cw = tw(d, "收起", fctl) + 54
    rr(d, (rx - cw, fy, rx, fy2), 24, fill=(16, 34, 58, 240), outline=(55, 99, 140, 235), width=1.4)
    d.polygon([(n(rx - cw + 19), n(fy + 19)), (n(rx - cw + 32), n(fy + 19)), (n(rx - cw + 25.5), n(fy + 29))], fill="#b6d7fb")
    text(d, rx - cw + 40, fy + 22, "收起", fctl, "#b6d7fb", "lm")

    # Native composer mock, deliberately empty except for its placeholder.
    rr(d, (130, 913, 1470, 1057), 30, fill=(23, 34, 54, 250), outline=(60, 82, 115, 240), width=1.6)
    text(d, 166, 974, "发消息或创建任务，/ 调用指令，@ 文件或对话", font(29), "#8fa5c4", "lm")
    # Small toolbar hints, no account or balance information.
    d.ellipse((n(166), n(1011), n(184), n(1029)), outline="#91a9c7", width=n(2))
    text(d, 168, 1019, "+", font(24, "bold"), "#91a9c7", "mm")
    # Round blue send button with an upward arrow.
    d.ellipse((n(1381), n(957), n(1441), n(1017)), fill="#35b8ef")
    d.line([(n(1411), n(1002)), (n(1411), n(973))], fill="#f1fbff", width=n(4))
    d.line([(n(1399), n(986)), (n(1411), n(973)), (n(1423), n(986))], fill="#f1fbff", width=n(4), joint="curve")

    # Small footer / promotion, intentionally impersonal.
    text(d, 800, 1123, "它是独立监督员，不是强停开关：主代理在下一个决策点接收纠偏；通知在收尾时由独立调用生成。",
         font(21), "#8197b4", "mm")
    text(d, 800, 1155, "开源 · MIT  ·  github.com/L1yuxuan/dsh-live-feedback  ·  好用欢迎点一颗 Star",
         font(21, "bold"), "#a9cbe8", "mm")

    final = img.convert("RGB").resize((W, H), Image.Resampling.LANCZOS)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    final.save(OUT, "PNG", optimize=True)
    print(f"{OUT} {final.size} {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    build()
