"""
Export the open .blend as a web-ready .glb for the interior review site.

Run it in Blender: Scripting tab > Open > this file > Run Script.
It writes <your file name>_web.glb next to your .blend, then reloads the .blend
so nothing in your file is changed (save your work before running it).

Why it exists: Blender's glTF exporter only understands an image (or a flat colour)
plugged into Base Color. Colour made with Mix, Hue/Saturation, Gamma, Map Range or
Color Ramp nodes is dropped, so tinted fabrics and walls come out the wrong colour.
This script works those node chains out on the texture pixels first, so the web file
gets the colour you see in Blender.
"""
import bpy, os, time
from collections import defaultdict
import numpy as np

LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)
MAX_TEX = 1024  # textures are scaled down to this for the web (download and GPU memory)


class Unsupported(Exception):
    pass


PROCEDURAL = {'TEX_NOISE', 'TEX_WAVE', 'TEX_VORONOI', 'TEX_BRICK', 'TEX_MUSGRAVE', 'TEX_MAGIC', 'TEX_CHECKER', 'TEX_GRADIENT'}


def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def rgb_to_hsv(c):
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    mx, mn = c.max(-1), c.min(-1)
    d = mx - mn
    h = np.zeros_like(mx)
    nz = d > 1e-8
    rm = nz & (mx == r); gm = nz & (mx == g) & ~rm; bm = nz & ~rm & ~gm
    h[rm] = ((g - b)[rm] / d[rm]) % 6
    h[gm] = (b - r)[gm] / d[gm] + 2
    h[bm] = (r - g)[bm] / d[bm] + 4
    s = np.where(mx > 1e-8, d / np.maximum(mx, 1e-8), 0)
    return np.stack([h / 6, s, mx], -1)


def hsv_to_rgb(hsv):
    h, s, v = hsv[..., 0] * 6, hsv[..., 1], hsv[..., 2]
    i = np.floor(h).astype(int) % 6
    f = h - np.floor(h)
    p, q, t = v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))
    choices = [np.stack(x, -1) for x in ((v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q))]
    out = np.zeros(h.shape + (3,), np.float32)
    for k, ch in enumerate(choices):
        out[i == k] = ch[i == k]
    return out


class Chain:
    """Evaluates a Base Color node chain on texture pixels (linear colour)."""

    def __init__(self):
        self.vector = None  # the socket feeding the textures' Vector input (they must all share it)
        self.shape = None
        self.images = []
        self.approx = False  # True when a procedural texture or a second mapping was averaged

    def color(self, sock):
        v = self.value_of(sock)
        if np.ndim(v) == 0 or (np.ndim(v) >= 1 and np.shape(v)[-1] != 3):
            v = np.repeat(np.asarray(v, np.float32)[..., None], 3, -1)  # float -> grey
        return np.asarray(v, np.float32)

    def scalar(self, sock):
        v = self.value_of(sock)
        if np.ndim(v) >= 1 and np.shape(v)[-1] == 3:
            v = v @ LUMA  # colour -> float, as Blender does
        return np.asarray(v, np.float32)

    def value_of(self, sock):
        if not sock.links:
            dv = sock.default_value
            try:
                return np.array(dv[:3], np.float32)
            except TypeError:
                return np.float32(dv)
        link = sock.links[0]
        return self.node(link.from_node, link.from_socket)

    def node(self, n, out_sock):
        t = n.type
        if t == 'REROUTE':
            return self.value_of(n.inputs[0])
        if t == 'TEX_IMAGE':
            return self.texture(n, out_sock)
        if t == 'MIX' and n.data_type == 'RGBA':
            f = self.scalar(n.inputs[0])
            f = f[..., None] if np.ndim(f) else f
            a, b = self.color(n.inputs[6]), self.color(n.inputs[7])
            ops = {
                'MIX': lambda: b,
                'MULTIPLY': lambda: a * b,
                'ADD': lambda: a + b,
                'SUBTRACT': lambda: a - b,
                'SCREEN': lambda: 1 - (1 - a) * (1 - b),
                'DARKEN': lambda: np.minimum(a, b),
                'LIGHTEN': lambda: np.maximum(a, b),
                'OVERLAY': lambda: np.where(a < 0.5, 2 * a * b, 1 - 2 * (1 - a) * (1 - b)),
            }
            if n.blend_type not in ops:
                raise Unsupported('Mix ' + n.blend_type)
            r = a + (ops[n.blend_type]() - a) * f
            return np.clip(r, 0, 1) if n.clamp_result else r
        if t == 'MAP_RANGE' and n.data_type == 'FLOAT' and n.interpolation_type == 'LINEAR':
            v, a0, a1, b0, b1 = (self.scalar(n.inputs[i]) for i in range(5))
            r = (v - a0) / np.where(np.abs(a1 - a0) < 1e-8, 1e-8, a1 - a0) * (b1 - b0) + b0
            return np.clip(r, np.minimum(b0, b1), np.maximum(b0, b1)) if n.clamp else r
        if t == 'RGBTOBW':
            return self.color(n.inputs[0]) @ LUMA
        if t == 'GAMMA':
            return np.maximum(self.color(n.inputs[0]), 0) ** self.scalar(n.inputs[1])
        if t == 'INVERT':
            f, c = self.scalar(n.inputs[0]), self.color(n.inputs[1])
            f = f[..., None] if np.ndim(f) else f
            return c + (1 - c - c) * f
        if t == 'BRIGHTCONTRAST':
            c, br, co = self.color(n.inputs[0]), self.scalar(n.inputs[1]), self.scalar(n.inputs[2])
            a = 1 + co
            return np.maximum(a * c + (br - co * 0.5), 0)
        if t == 'HUE_SAT':
            h, s, v, f = (self.scalar(n.inputs[i]) for i in range(4))
            c = self.color(n.inputs[4])
            hsv = rgb_to_hsv(c.astype(np.float32))
            hsv[..., 0] = (hsv[..., 0] + h - 0.5) % 1  # hue 0.5 means no shift
            hsv[..., 1] = np.clip(hsv[..., 1] * s, 0, 1)
            hsv[..., 2] = hsv[..., 2] * v
            f = f[..., None] if np.ndim(f) else f
            return c + (hsv_to_rgb(hsv) - c) * f
        if t == 'VALTORGB':
            ramp = n.color_ramp
            if ramp.interpolation not in ('LINEAR', 'CONSTANT', 'EASE'):
                raise Unsupported('Color Ramp ' + ramp.interpolation)
            x = self.scalar(n.inputs[0])
            pos = [e.position for e in ramp.elements]
            cols = np.array([e.color[:3] for e in ramp.elements], np.float32)
            if ramp.interpolation == 'CONSTANT':
                idx = np.clip(np.searchsorted(pos, x, side='right') - 1, 0, len(pos) - 1)
                return cols[idx]
            return np.stack([np.interp(x, pos, cols[:, k]) for k in range(3)], -1)
        if t == 'MATH':
            a, b, c = (self.scalar(n.inputs[i]) for i in range(3))
            ops = {
                'ADD': lambda: a + b, 'SUBTRACT': lambda: a - b, 'MULTIPLY': lambda: a * b,
                'DIVIDE': lambda: a / np.where(np.abs(b) < 1e-8, 1e-8, b), 'POWER': lambda: np.maximum(a, 0) ** b,
                'MULTIPLY_ADD': lambda: a * b + c, 'MINIMUM': lambda: np.minimum(a, b),
                'MAXIMUM': lambda: np.maximum(a, b), 'ABSOLUTE': lambda: np.abs(a),
            }
            if n.operation not in ops:
                raise Unsupported('Math ' + n.operation)
            r = ops[n.operation]()
            return np.clip(r, 0, 1) if n.use_clamp else r
        if t == 'CURVE_RGB':
            f, c = self.scalar(n.inputs[0]), self.color(n.inputs[1])
            cm = n.mapping
            cm.initialize()
            xs = np.linspace(0, 1, 256)
            comb = np.array([cm.evaluate(cm.curves[3], x) for x in xs])
            chans = [np.array([cm.evaluate(cm.curves[k], x) for x in xs]) for k in range(3)]
            out = np.stack([np.interp(np.interp(c[..., k], xs, comb), xs, chans[k]) for k in range(3)], -1)
            f = f[..., None] if np.ndim(f) else f
            return c + (out - c) * f
        if t in PROCEDURAL:
            # Procedural patterns can't become pixels without UV baking: use their average.
            self.approx = True
            if out_sock.type == 'RGBA':
                if t == 'TEX_BRICK':
                    return (self.color(n.inputs['Color1']) + self.color(n.inputs['Color2'])) / 2
                return np.full(3, 0.5, np.float32)
            return np.float32(0.5)
        raise Unsupported(t)

    def texture(self, n, out_sock):
        img = n.image
        if not img or not img.size[0]:
            raise Unsupported('missing image')
        vec = n.inputs['Vector'].links[0].from_socket if n.inputs['Vector'].links else None
        w, h = img.size
        px = np.empty(w * h * img.channels, np.float32)
        img.pixels.foreach_get(px)
        px = px.reshape(h, w, img.channels)
        if self.images and vec != self.vector:
            # A second texture with its own tiling: only its average colour can be combined.
            self.approx = True
            px = px.reshape(-1, img.channels).mean(0)
            rgb = px[:3]
            if out_sock.name == 'Alpha':
                return np.float32(px[3] if img.channels == 4 else 1)
            return srgb_to_lin(rgb) if img.colorspace_settings.name == 'sRGB' and not img.is_float else rgb
        self.vector = vec
        if self.shape and self.shape != (h, w):  # nearest resample to the first texture's size
            yy = (np.arange(self.shape[0]) * h // self.shape[0])[:, None]
            xx = (np.arange(self.shape[1]) * w // self.shape[1])[None, :]
            px = px[yy, xx]
        self.shape = self.shape or (h, w)
        self.images.append(img)
        if out_sock.name == 'Alpha':
            return px[..., 3] if img.channels == 4 else np.float32(1)
        rgb = px[..., :3]
        is_srgb = img.colorspace_settings.name in ('sRGB', 'Filmic sRGB', 'AgX Base sRGB') and not img.is_float
        return srgb_to_lin(rgb) if is_srgb else rgb


def bake_base_colors(objs):
    """Replace node-made Base Color with a computed texture or flat colour. Returns report lines."""
    report = []
    mats = {m for o in objs for m in o.data.materials if m and m.use_nodes}
    for m in mats:
        nt = m.node_tree
        p = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if not p:
            continue
        bc = p.inputs['Base Color']
        if not bc.links or bc.links[0].from_node.type == 'TEX_IMAGE':
            continue
        ch = Chain()
        try:
            col = ch.color(bc)
        except Unsupported as e:
            report.append(f'kept as is: {m.name} ({e})')
            continue
        for l in list(bc.links):
            nt.links.remove(l)
        if np.ndim(col) == 1:  # no texture involved: a flat colour
            bc.default_value = (*np.clip(col, 0, 1), 1)
            report.append(f'flat colour: {m.name}' + (' (pattern averaged)' if ch.approx else ''))
            continue
        h, w = col.shape[:2]
        step = max(1, int(np.ceil(max(h, w) / MAX_TEX)))
        col = col[::step, ::step]
        h, w = col.shape[:2]
        img = bpy.data.images.new(f'{m.name}_basecolor_web', w, h, alpha=False)
        img.pixels.foreach_set(np.concatenate([lin_to_srgb(col), np.ones((h, w, 1), np.float32)], -1).astype(np.float32).ravel())
        img.pack()
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = img
        if ch.vector:  # keep the same tiling/mapping as the original texture
            nt.links.new(ch.vector, tex.inputs['Vector'])
        nt.links.new(tex.outputs['Color'], bc)
        report.append(f'baked texture: {m.name} ({w}x{h})' + (' (pattern averaged)' if ch.approx else ''))
    return report


def drop_empty_images(objs):
    """Unplug image nodes whose picture is missing; the exporter would write broken textures."""
    n = 0
    for m in {m for o in objs for m in o.data.materials if m and m.use_nodes}:
        for node in list(m.node_tree.nodes):
            if node.type == 'TEX_IMAGE' and (not node.image or not node.image.size[0]):
                m.node_tree.nodes.remove(node)
                n += 1
    return n


def shrink_textures():
    n = 0
    for img in bpy.data.images:
        w, h = img.size
        if w and h and max(w, h) > MAX_TEX:
            k = MAX_TEX / max(w, h)
            img.scale(max(1, int(w * k)), max(1, int(h * k)))
            n += 1
    return n


def merge_by_collection(objs):
    """Join each collection's meshes into one object: the browser draws per object and material,
    so 800 objects become a few dozen draw calls. Cameras and lights stay separate."""
    for o in bpy.context.scene.objects:  # keep lamps and cameras where they are when parents merge
        if o.type in ('LIGHT', 'CAMERA') and o.parent:
            mw = o.matrix_world.copy()
            o.parent = None
            o.matrix_world = mw
    groups = defaultdict(list)
    for o in objs:
        groups[o.users_collection[0].name if o.users_collection else ''].append(o)
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    before = len(objs)
    for group in groups.values():
        bpy.ops.object.select_all(action='DESELECT')
        for o in group:
            o.hide_select = False
            o.select_set(True)
        bpy.context.view_layer.objects.active = group[0]
        bpy.ops.object.make_single_user(object=True, obdata=True)
        bpy.ops.object.convert(target='MESH')  # applies modifiers
        if len(group) > 1:
            bpy.ops.object.join()
    return before, len(groups)


def main():
    src = bpy.data.filepath
    if not src:
        raise RuntimeError('Save the .blend first.')
    if bpy.data.is_dirty:
        raise RuntimeError('Save your changes first: this script reloads the file when it is done.')
    out = os.path.splitext(src)[0] + '_web.glb'
    t0 = time.time()
    objs = [o for o in bpy.context.scene.objects if o.type == 'MESH' and o.visible_get()]
    try:
        empty = drop_empty_images(objs)
        report = bake_base_colors(objs)
        shrunk = shrink_textures()
        merged = merge_by_collection(objs)
        bpy.ops.export_scene.gltf(
            filepath=out, export_format='GLB', use_visible=True,
            export_cameras=True, export_lights=True, export_apply=True,
            export_image_format='WEBP', export_yup=True, export_animations=False,
            export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
        )
    finally:
        bpy.ops.wm.revert_mainfile()  # leave the .blend exactly as it was
    mb = os.path.getsize(out) / 1e6
    print(f'\nWrote {out} ({mb:.1f} MB) in {time.time() - t0:.0f} s')
    print(f'Removed {empty} missing-image nodes, scaled down {shrunk} textures, merged {merged[0]} objects into {merged[1]}')
    print('\n'.join(sorted(report)))
    return {'file': out, 'mb': round(mb, 1), 'missing_images_removed': empty, 'textures_scaled': shrunk,
            'objects': f'{merged[0]} -> {merged[1]}', 'materials': len(report)}


if __name__ == '__main__':
    main()
