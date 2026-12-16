import gzip
import json
import os
import struct
import zlib

NBT_DIR = r"C:\Users\tahie\Documents\Default Project\mapartmaker\output"
OUT_DIR = r"C:\Users\tahie\Documents\build 1.21.11\team-build-manager"


def read_nbt(path):
    with gzip.open(path, "rb") as f:
        data = f.read()
    pos = 0

    def u8():
        nonlocal pos
        v = data[pos]
        pos += 1
        return v

    def i16():
        nonlocal pos
        v = struct.unpack(">h", data[pos : pos + 2])[0]
        pos += 2
        return v

    def i32():
        nonlocal pos
        v = struct.unpack(">i", data[pos : pos + 4])[0]
        pos += 4
        return v

    def i64():
        nonlocal pos
        v = struct.unpack(">q", data[pos : pos + 8])[0]
        pos += 8
        return v

    def f32():
        nonlocal pos
        v = struct.unpack(">f", data[pos : pos + 4])[0]
        pos += 4
        return v

    def f64():
        nonlocal pos
        v = struct.unpack(">d", data[pos : pos + 8])[0]
        pos += 8
        return v

    def string():
        nonlocal pos
        n = struct.unpack(">H", data[pos : pos + 2])[0]
        pos += 2
        s = data[pos : pos + n].decode("utf-8", errors="replace")
        pos += n
        return s

    def payload(tag):
        nonlocal pos
        if tag == 1:
            return struct.unpack(">b", data[pos : pos + 1])[0] if not (pos := pos + 1) else 0
        if tag == 2:
            return i16()
        if tag == 3:
            return i32()
        if tag == 4:
            return i64()
        if tag == 5:
            return f32()
        if tag == 6:
            return f64()
        if tag == 7:
            n = i32()
            arr = data[pos : pos + n]
            pos += n
            return arr
        if tag == 8:
            return string()
        if tag == 9:
            sub = u8()
            n = i32()
            return [payload(sub) for _ in range(n)]
        if tag == 10:
            obj = {}
            while True:
                t = u8()
                if t == 0:
                    break
                k = string()
                obj[k] = payload(t)
            return obj
        if tag == 11:
            n = i32()
            vals = struct.unpack(f">{n}i", data[pos : pos + 4 * n])
            pos += 4 * n
            return list(vals)
        if tag == 12:
            n = i32()
            vals = struct.unpack(f">{n}q", data[pos : pos + 8 * n])
            pos += 8 * n
            return list(vals)
        raise ValueError(f"Unknown NBT tag {tag}")

    root_tag = u8()
    _root_name = string()
    return payload(root_tag)


def write_png(path, width, height, rgba_bytes):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(rgba_bytes[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 6)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", ihdr))
        f.write(chunk(b"IDAT", idat))
        f.write(chunk(b"IEND", b""))


def main():
    os.makedirs(os.path.join(OUT_DIR, "data"), exist_ok=True)
    os.makedirs(os.path.join(OUT_DIR, "public"), exist_ok=True)

    # Full mapart: 44x29 maps = 5632 x 3712 blocks, centered at (0, 0) => X in [-2816, 2815], Z in [-1856, 1855]
    # 4x4 grid => each cell is 1408 x 928 blocks
    TOTAL_W = 5632
    TOTAL_H = 3712
    CELL_W = TOTAL_W // 4
    CELL_H = TOTAL_H // 4
    SCALE = 2  # 2816 x 1856 ultra-detailed preview (2x2 blocks per pixel)
    IMG_W = TOTAL_W // SCALE
    IMG_H = TOTAL_H // SCALE
    obs_grid = [0] * (IMG_W * IMG_H)
    cry_grid = [0] * (IMG_W * IMG_H)
    other_grid = [0] * (IMG_W * IMG_H)
    img = bytearray([0, 0, 0, 0] * (IMG_W * IMG_H))

    regions = []
    for r in range(1, 5):
        for c in range(1, 5):
            code = f"R{r}C{c}"
            nbt_path = os.path.join(NBT_DIR, f"MapArt_anarchy_44x29_{code}.nbt")
            nbt = read_nbt(nbt_path)
            size = nbt.get("size", [CELL_W, 1, CELL_H])
            palette = nbt.get("palette", [])
            blocks = nbt.get("blocks", [])

            palette_names = [p.get("Name", "minecraft:air") for p in palette]
            obs = 0
            cry = 0
            other = 0

            min_x = -2816 + (c - 1) * CELL_W
            max_x = min_x + size[0] - 1
            min_z = -1856 + (r - 1) * CELL_H
            max_z = min_z + size[2] - 1

            for b in blocks:
                st = b.get("state", 0)
                name = palette_names[st] if st < len(palette_names) else "minecraft:air"
                if name == "minecraft:air":
                    continue
                pos = b.get("pos", [0, 0, 0])
                gx = (c - 1) * CELL_W + pos[0]
                gz = (r - 1) * CELL_H + pos[2]
                px = gx // SCALE
                pz = gz // SCALE

                if name == "minecraft:obsidian":
                    obs += 1
                    if 0 <= px < IMG_W and 0 <= pz < IMG_H:
                        obs_grid[pz * IMG_W + px] += 1
                elif name == "minecraft:crying_obsidian":
                    cry += 1
                    if 0 <= px < IMG_W and 0 <= pz < IMG_H:
                        cry_grid[pz * IMG_W + px] += 1
                else:
                    other += 1
                    if 0 <= px < IMG_W and 0 <= pz < IMG_H:
                        other_grid[pz * IMG_W + px] += 1

            total = obs + cry + other
            note = ""
            if code == "R4C4":
                note = "Chú ý logo tròn 3x3 của nhóm khác ở X:1508, Y:319, Z:1488 (chỉ chạm ~150 block chóp gai quanh X:1422, Z:1330)."
            elif code in ("R2C2", "R2C3", "R3C2", "R3C3"):
                note = "Khu vực trung tâm quanh logo phượng hoàng cũ (1536x1536)."

            regions.append({
                "id": code,
                "row": r,
                "col": c,
                "width": size[0],
                "height": size[2],
                "minX": min_x,
                "maxX": max_x,
                "minZ": min_z,
                "maxZ": max_z,
                "centerX": (min_x + max_x) // 2,
                "centerZ": (min_z + max_z) // 2,
                "y": 319,
                "obsidian": obs,
                "cryingObsidian": cry,
                "otherBlocks": other,
                "totalBlocks": total,
                "note": note,
            })
            print(f"{code}: size={size}, obs={obs:,}, cry={cry:,}, total={total:,}")

    seed_path = os.path.join(OUT_DIR, "data", "regions_seed.json")
    with open(seed_path, "w", encoding="utf-8") as f:
        json.dump(regions, f, ensure_ascii=False, indent=2)

    for cell_i in range(IMG_W * IMG_H):
        o = obs_grid[cell_i]
        c = cry_grid[cell_i]
        ot = other_grid[cell_i]
        tot = o + c + ot
        if tot == 0:
            continue
        if c >= o and c >= ot:
            color = (176, 72, 255)
        elif o > c and c > 0:
            # Obsidian cell containing a crying_obsidian light point
            color = (118, 68, 198)
        elif o >= c and o >= ot:
            color = (38, 28, 60)
        else:
            color = (120, 130, 150)
        alpha = 255 if tot >= 3 else max(75, int(255 * tot / 4))
        idx = cell_i * 4
        img[idx] = color[0]
        img[idx + 1] = color[1]
        img[idx + 2] = color[2]
        img[idx + 3] = alpha

    png_path = os.path.join(OUT_DIR, "public", "logo-preview.png")
    write_png(png_path, IMG_W, IMG_H, img)
    print(f"Wrote {seed_path} and {png_path}")


if __name__ == "__main__":
    main()
