#!/usr/bin/env python3
"""Generate ReadAloud extension icons as PNGs, with no third-party deps.

Draws a speaker glyph with sound waves on an indigo->violet rounded square.
Uses 4x supersampling for smooth edges. Run: python3 tools/make_icons.py
"""
import math
import os
import struct
import zlib

SIZES = [16, 32, 48, 128]
SS = 4  # supersample factor

# palette (r, g, b)
BG_TOP = (99, 102, 241)      # indigo-500
BG_BOTTOM = (139, 92, 246)   # violet-500
FG = (255, 255, 255)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rounded_rect(x, y, w, h, r):
    """Return signed-ish coverage: True if (x,y) inside rounded rect [0,w]x[0,h]."""
    # clamp to nearest corner circle center
    cx = min(max(x, r), w - r)
    cy = min(max(y, r), h - r)
    dx = x - cx
    dy = y - cy
    return dx * dx + dy * dy <= r * r


def render(size):
    n = size * SS
    # RGBA buffer
    px = bytearray(n * n * 4)

    body_l, body_r = 0.22 * n, 0.36 * n
    body_t, body_b = 0.40 * n, 0.60 * n
    cone_r = 0.52 * n
    cone_t_at_r, cone_b_at_r = 0.24 * n, 0.76 * n
    cx, cy = 0.50 * n, 0.50 * n
    wave_radii = [0.20 * n, 0.29 * n, 0.38 * n]
    wave_band = 0.030 * n
    corner = 0.22 * n

    for y in range(n):
        for x in range(n):
            i = (y * n + x) * 4
            inside_bg = rounded_rect(x + 0.5, y + 0.5, n, n, corner)
            if not inside_bg:
                # transparent
                continue
            # background gradient
            t = y / (n - 1)
            r, g, b = lerp(BG_TOP, BG_BOTTOM, t)

            fx, fy = x + 0.5, y + 0.5
            is_fg = False

            # speaker rectangular body
            if body_l <= fx <= body_r and body_t <= fy <= body_b:
                is_fg = True
            # speaker cone (triangle widening to the right)
            if body_r <= fx <= cone_r:
                frac = (fx - body_r) / (cone_r - body_r)
                top = body_t + (cone_t_at_r - body_t) * frac
                bot = body_b + (cone_b_at_r - body_b) * frac
                if top <= fy <= bot:
                    is_fg = True
            # sound-wave arcs on the right side
            dx, dy = fx - cx, fy - cy
            dist = math.hypot(dx, dy)
            ang = math.degrees(math.atan2(dy, dx))
            if -55 <= ang <= 55 and fx > cx:
                for wr in wave_radii:
                    if abs(dist - wr) <= wave_band:
                        is_fg = True
                        break

            if is_fg:
                r, g, b = FG
            px[i] = r
            px[i + 1] = g
            px[i + 2] = b
            px[i + 3] = 255

    # downsample SSxSS -> size with simple box filter (averages incl. alpha)
    out = bytearray(size * size * 4)
    for oy in range(size):
        for ox in range(size):
            ar = ag = ab = aa = 0
            for sy in range(SS):
                for sx in range(SS):
                    ix = ((oy * SS + sy) * n + (ox * SS + sx)) * 4
                    a = px[ix + 3]
                    ar += px[ix] * a
                    ag += px[ix + 1] * a
                    ab += px[ix + 2] * a
                    aa += a
            oi = (oy * size + ox) * 4
            if aa == 0:
                # fully transparent
                out[oi:oi + 4] = b"\x00\x00\x00\x00"
            else:
                out[oi] = ar // aa
                out[oi + 1] = ag // aa
                out[oi + 2] = ab // aa
                out[oi + 3] = aa // (SS * SS)
    return out


def write_png(path, size, rgba):
    def chunk(typ, data):
        c = typ + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c) & 0xFFFFFFFF)

    # add filter byte (0) per scanline
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)
        raw.extend(rgba[y * stride:(y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    data = (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(data)


def main():
    out_dir = os.path.join(os.path.dirname(__file__), "..", "icons")
    os.makedirs(out_dir, exist_ok=True)
    for s in SIZES:
        rgba = render(s)
        path = os.path.join(out_dir, f"icon{s}.png")
        write_png(path, s, rgba)
        print("wrote", os.path.relpath(path))


if __name__ == "__main__":
    main()
