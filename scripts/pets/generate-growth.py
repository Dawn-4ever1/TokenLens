"""Five tiles share a crown-local box (-.75,-1.25) to (.75,.75).
The band and its stalks are separate so the feet stay planted during sway.
"""
import argparse
import math
from pathlib import Path
import runpy

from PIL import Image, ImageDraw

CROWNS = runpy.run_path(str(Path(__file__).with_name("generate-crowns.py")))


def stickers(pixel):
    w, h, ss = (12, 8, 1) if pixel else (40, 24, 4)
    tile = (int(1.5*w), 2*h)
    sheet = Image.new("RGBA", (tile[0], tile[1]*5))
    for layer in range(5):
        art = Image.new("RGBA", (tile[0]*ss, tile[1]*ss))
        d = ImageDraw.Draw(art)

        def points(coords):
            return [(round((x+.75)*w*ss-.5), round((y+1.25)*h*ss-.5)) for x, y in coords]

        def line(coords, color, thickness):
            d.line(points(coords), fill=color, width=max(1, round(w*ss*thickness)), joint="curve")

        def shape(coords, fill, edge=None):
            d.polygon(points(coords), fill=fill)
            if edge:
                line([*coords, coords[0]], edge, .055)

        def star(x, y, radius, tilt=0):
            if pixel:
                # At Clawd's scale a polygon outline swallows the entire gold
                # interior. Ink the five points and a one-pixel glint by hand.
                stamp = ["..B..", "..y..", "BwyyB", ".yyy.", ".B.B."]
                palette = {"b": "#87552d", "B": "#744318", "y": "#ffd05c", "w": "#fff4cb"}
                cx, cy = points([(x, y)])[0]
                for j, row in enumerate(stamp):
                    for i, tone in enumerate(row):
                        if tone in palette:
                            d.point((cx+i-len(row)//2, cy+j-len(stamp)//2), palette[tone])
                return
            # Compensate the non-square crown coordinate system.
            pts = []
            for i in range(10):
                a = math.radians(i*36-90+tilt)
                r = radius if i % 2 == 0 else radius*.48
                pts.append((x+math.cos(a)*r, y+math.sin(a)*r*w/h))
            shape(pts, "#ffd263", "#744318")
            d.point(points([(x-.03, y-.06)])[0], fill="#fffae2")
            if not pixel:
                line([(x-.043, y-.09), (x+.008, y-.14)], "#fffae2", .038)

        if layer == 0 and pixel:
            # A rotated polygon breaks into stray steps on Clawd's 1:1 grid.
            # Hand-ink an upright paper crown instead: three blunt teeth, a
            # pencil star and a shaded fold, with the brim on the crowns' row.
            stamp = ["...aa...aa...aa...",
                     "...aba.abba.aba...",
                     "...abbabssbabba...",
                     "...abbbssssbbba...",
                     "...abbbbssbbbba...",
                     "...acccccccccca...",
                     "...aaaaaaaaaaaa..."]
            palette = {"a": "#a5865e", "b": "#f3da9a", "c": "#d7bb82", "s": "#997748"}
            for j, row in enumerate(stamp):
                for i, tone in enumerate(row):
                    if tone in palette:
                        d.point((i, 5 + j), palette[tone])
        elif layer == 0:
            # A cut strip of matte birthday paper. Each tooth has a short,
            # blunt plateau. Rotate around the middle of the brim in cell space.
            tilt = math.radians(-8)
            def paper(coords):
                return [(x*math.cos(tilt) - y*h/w*math.sin(tilt),
                         x*w/h*math.sin(tilt) + y*math.cos(tilt)) for x, y in coords]
            rim = [(-.47,.12), (-.50,-.60), (-.49,-.65), (-.46,-.64), (-.32,-.38),
                   (-.27,-.62), (-.24,-.66), (-.22,-.64), (-.11,-.39),
                   (-.035,-.66), (0,-.70), (.03,-.68), (.13,-.39),
                   (.22,-.63), (.25,-.67), (.28,-.64), (.36,-.39),
                   (.46,-.59), (.49,-.61), (.50,-.58), (.46,.12),
                   (.12,.145), (-.22,.145)]
            shape(paper(rim), "#f3da9a")
            line(paper(rim + [rim[0]]), "#a5865e", .028)
            line(paper([(-.43,.035), (-.14,.015), (.10,.015), (.43,-.025)]),
                 "#d7bb82", .021)
            if pixel:
                # Five hinted graphite marks with the paper showing through.
                cx, cy = points(paper([(0.,-.23)]))[0]
                for dx, dy in [(0,-1),(-2,0),(2,0),(-1,1),(1,1)]:
                    d.point((cx+dx,cy+dy), fill="#a5865e")
            else:
                ink = []
                for i in range(10):
                    a = math.radians(i*36 - 96)
                    r = .104 if i % 2 == 0 else .045
                    ink.append((math.cos(a)*r, -.22 + math.sin(a)*r*w/h))
                line(paper(ink+[ink[0]]), "#997748", .025)
        elif layer == 1:
            arc = [(-.47,.16), (-.35,.015), (-.17,-.06), (0,-.09),
                   (.17,-.06), (.35,.015), (.47,.16)]
            line(arc, "#744318", .10)
            if not pixel:
                line([(x,y-.035) for x,y in arc], "#f5be57", .046)
        elif layer == 2:
            for side in [-1, 1]:
                line([(side*x,y) for x,y in [(.23,.005),(.29,-.17),(.23,-.27),
                     (.32,-.38),(.28,-.48),(.32,-.57)]], "#87552d", .061)
                star(side*.32,-.65,.17,side*10)
        else:
            silver = layer == 3
            scale = .85 if silver else 1
            def scaled(pts):
                return [(x*scale, y*scale) for x,y in pts]
            shape(scaled(CROWNS["SHAPE"]), "#dae4ec" if silver else "#f7bd43",
                  "#536473" if silver else "#744318")
            line(scaled([(-.36,.05),(.36,.05)]), "#91a6b6" if silver else "#d8892d", .05)
            line(scaled([(-.36,-.14),(-.17,-.14)]), "#ffffff" if silver else "#fff1b1", .04)
            shape(scaled([(0,-.58),(.14,-.28),(0,-.035),(-.14,-.28)]),
                  "#78bfe8" if silver else "#fff5d3")
        if ss > 1:
            art = art.resize(tile, Image.Resampling.LANCZOS)
        sheet.paste(art, (0, layer*tile[1]))
    return sheet


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=CROWNS["ART"] / "growth")
    folder = parser.parse_args().out
    folder.mkdir(parents=True, exist_ok=True)
    for pixel, name in [(False, "hd"), (True, "pixel")]:
        stickers(pixel).save(folder / f"{name}.png", optimize=True)
