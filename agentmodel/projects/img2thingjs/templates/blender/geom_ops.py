"""
img2blender · bpy geometry helpers (Boolean / Bevel / solidify).

Imported by scripts/build_scene.py inside Blender. Prefer real mesh ops
over stacking fake recess boxes (ThingJS anti-pattern).
"""

from __future__ import annotations


def add_box(bpy, name: str, loc, size, collection, *, mat=None):
    """size = (X, Y, Z) full extents; loc = center; Blender Z-up."""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (float(size[0]), float(size[1]), float(size[2]))
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    try:
        if obj.name not in collection.objects:
            collection.objects.link(obj)
        if obj.name in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.unlink(obj)
    except Exception:
        pass
    if mat is not None:
        if obj.data.materials:
            obj.data.materials[0] = mat
        else:
            obj.data.materials.append(mat)
    return obj


def boolean_difference(bpy, target, cutter, *, name_suffix="_cut"):
    """Carve cutter out of target (true inset / entrance void)."""
    mod = target.modifiers.new(name=f"Bool{name_suffix}", type="BOOLEAN")
    mod.operation = "DIFFERENCE"
    mod.solver = "EXACT"
    try:
        mod.operand_type = "OBJECT"
    except Exception:
        pass
    mod.object = cutter
    bpy.context.view_layer.objects.active = target
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        # Keep modifier if apply fails (older builds)
        pass
    try:
        bpy.data.objects.remove(cutter, do_unlink=True)
    except Exception:
        cutter.hide_render = True
        cutter.hide_viewport = True
    return target


def bevel_edges(bpy, obj, *, width=0.08, segments=2, limit="ANGLE", angle=30.0):
    """Optional light edge round — NEVER on blockout/structural mass-* boxes.

    Massing must stay sharp orthogonal boxes (横平竖直). Blanket Bevel wastes
    faces and softens the silhouette. Only call for a few form-pass details
    when the reference clearly shows a rounded parapet/cap — not every cube.
    """
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    mod = obj.modifiers.new(name="Bevel", type="BEVEL")
    mod.width = float(width)
    mod.segments = int(segments)
    try:
        mod.limit_method = limit
        if limit == "ANGLE":
            import math

            mod.angle_limit = math.radians(angle)
    except Exception:
        pass
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        pass
    return obj


def solidify(bpy, obj, *, thickness=0.12):
    """Shell thickness for facade plates."""
    mod = obj.modifiers.new(name="Solidify", type="SOLIDIFY")
    mod.thickness = float(thickness)
    mod.offset = 1.0
    bpy.context.view_layer.objects.active = obj
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        pass
    return obj


def densify_edges(bpy, obj, *, cuts=2, min_length=0.0):
    """Uniform edge subdivision (legacy). Prefer place_band_knots for folds.

    Blind high ``cuts`` on every edge adds noise mid-span verts and still
    misses fold breakpoints. Use place_band_knots / insert_control_loops
    for continuous-band displace.
    """
    import bmesh

    if int(cuts) <= 0:
        return obj
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.edges.ensure_lookup_table()
    edges = list(bm.edges)
    if float(min_length) > 0:
        edges = [e for e in edges if e.calc_length() >= float(min_length)]
    if edges:
        bmesh.ops.subdivide_edges(
            bm,
            edges=edges,
            cuts=int(cuts),
            use_grid_fill=False,
        )
        bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


def add_edge_loops(bpy, obj, *, cuts=2, axis="Z"):
    """Uniform densify on axis-aligned edges — prefer place_band_knots."""
    import bmesh
    from mathutils import Vector

    axis_i = {"X": 0, "Y": 1, "Z": 2}.get(str(axis).upper(), 2)
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    mats = obj.matrix_world
    chosen = []
    for e in bm.edges:
        a = mats @ e.verts[0].co
        b = mats @ e.verts[1].co
        d = Vector(b - a)
        if d.length < 1e-6:
            continue
        if abs(d[axis_i]) >= 0.55 * d.length:
            chosen.append(e)
    if not chosen:
        chosen = list(bm.edges)
    if chosen and int(cuts) > 0:
        bmesh.ops.subdivide_edges(
            bm,
            edges=chosen,
            cuts=int(cuts),
            use_grid_fill=False,
        )
        bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


def place_band_knots(bpy, obj, *, knots, axis="Z"):
    """Insert control loops only at fold breakpoints (generic, path-aware).

    ``knots``: iterable of normalized 0..1 positions along ``axis`` (building
    height/width). Place verts where the recess band turns / breaks — not
    uniform mid-span cuts. Straight spans between knots stay sparse.

    Example::
        # three fold heights on a tower (from reference silhouette)
        place_band_knots(bpy, mass, knots=(0.22, 0.48, 0.72), axis='Z')
        push_band(bpy, mass, start=0.20, end=0.26, inset=0.5)
    """
    import bmesh
    from mathutils import Vector

    axis_i = {"X": 0, "Y": 1, "Z": 2}.get(str(axis).upper(), 2)
    ks = sorted(
        {
            max(0.0, min(1.0, float(k)))
            for k in (knots or [])
            if k is not None
        }
    )
    if not ks:
        return obj

    mats = obj.matrix_world
    pts = [mats @ Vector(c) for c in obj.bound_box]
    lo = min(p[axis_i] for p in pts)
    hi = max(p[axis_i] for p in pts)
    span = max(hi - lo, 1e-6)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.edges.ensure_lookup_table()
    bm.verts.ensure_lookup_table()

    for kn in ks:
        target = lo + kn * span
        # Edges that cross this isolevel along axis → subdivide once at parameter.
        cross = []
        for e in list(bm.edges):
            c0 = mats @ e.verts[0].co
            c1 = mats @ e.verts[1].co
            a0, a1 = c0[axis_i], c1[axis_i]
            if (a0 - target) * (a1 - target) > 0:
                continue
            if abs(a1 - a0) < 1e-8:
                continue
            cross.append(e)
        if not cross:
            continue
        # One cut per crossing edge ≈ a control loop at the fold height.
        bmesh.ops.subdivide_edges(
            bm,
            edges=cross,
            cuts=1,
            use_grid_fill=False,
        )
        bm.edges.ensure_lookup_table()
        bm.verts.ensure_lookup_table()

    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


def insert_control_loops(bpy, obj, *, positions, axis="Z"):
    """Alias of place_band_knots — fold-point loops from reference-normalized positions."""
    return place_band_knots(bpy, obj, knots=positions, axis=axis)


def inset_faces(bpy, obj, *, thickness=0.35, depth=0.0):
    """Generic face inset (displace craft). Prefer for continuous recess bands.

    Select faces in Edit Mode first, or pass an object with faces already
    selected. Keeps the main volume connected — unlike stacked Booleans.
    """
    import bmesh

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bm = bmesh.from_edit_mesh(obj.data)
    faces = [f for f in bm.faces if f.select]
    if not faces:
        faces = list(bm.faces)
        for f in faces:
            f.select = True
    if faces:
        bmesh.ops.inset_individual(
            bm,
            faces=faces,
            thickness=float(thickness),
            depth=float(depth),
            use_even_offset=True,
        )
        bmesh.update_edit_mesh(obj.data)
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def push_band(bpy, obj, *, axis="Z", start=0.0, end=1.0, inset=0.4):
    """Push a height (or width) band of verts inward along local -normal XY.

    Generic continuous-band recess without Boolean. ``start``/``end`` are
    normalized 0..1 along the chosen axis of the object's bounds.
    ``inset`` is world-unit inward distance on the horizontal plane.
    """
    from mathutils import Vector

    axis_i = {"X": 0, "Y": 1, "Z": 2}.get(str(axis).upper(), 2)
    mats = obj.matrix_world
    inv = mats.inverted()
    pts = [mats @ Vector(c) for c in obj.bound_box]
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    span = max((hi[axis_i] - lo[axis_i]), 1e-6)
    a0 = lo[axis_i] + float(start) * span
    a1 = lo[axis_i] + float(end) * span
    cx = 0.5 * (lo.x + hi.x)
    cy = 0.5 * (lo.y + hi.y)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="DESELECT")
    bpy.ops.object.mode_set(mode="OBJECT")
    for v in obj.data.vertices:
        wp = mats @ v.co
        if a0 - 1e-4 <= wp[axis_i] <= a1 + 1e-4:
            # Pull toward center in XY (generic inset of a storey band).
            dx = wp.x - cx
            dy = wp.y - cy
            r = (dx * dx + dy * dy) ** 0.5
            if r > 1e-4:
                scale = max(0.0, 1.0 - float(inset) / r)
                wp.x = cx + dx * scale
                wp.y = cy + dy * scale
                v.co = inv @ wp
    obj.data.update()
    return obj


def ensure_mat(bpy, name: str, rgba=(0.72, 0.74, 0.76, 1.0)):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    if not nt:
        return mat
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return mat
    base = bsdf.inputs.get("Base Color")
    if base is not None:
        try:
            base.default_value = rgba
        except Exception:
            pass
    return mat


def load_image_mat(bpy, name: str, image_path, fallback_rgba):
    from pathlib import Path

    mat = ensure_mat(bpy, name, fallback_rgba)
    p = Path(image_path)
    if not p.is_file():
        return mat
    nt = mat.node_tree
    if not nt:
        return mat
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return mat
    try:
        img = bpy.data.images.load(str(p), check_existing=True)
    except Exception:
        return mat
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.location = (-300, 200)
    base = bsdf.inputs.get("Base Color")
    if base is not None:
        try:
            nt.links.new(tex.outputs["Color"], base)
        except Exception:
            pass
    return mat


def _is_annex_mass(name: str) -> bool:
    n = (name or "").lower()
    return any(
        k in n
        for k in (
            "hall",
            "wing",
            "canopy",
            "annex",
            "garage",
            "colonade",
            "colonnade",
            "stair",
            "ramp",
        )
    )


def main_mass_world_bounds(bpy, objects=None):
    """World AABB of coplanar main masses (tower + primary podium). Skip annex."""
    from mathutils import Vector

    objs = objects
    if objs is None:
        objs = [
            o
            for o in bpy.data.objects
            if o.type == "MESH" and str(o.name).startswith("mass-")
        ]
    mains = [o for o in objs if not _is_annex_mass(o.name)]
    if not mains:
        mains = list(objs)
    xs, ys, zs = [], [], []
    for o in mains:
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            xs.append(p.x)
            ys.append(p.y)
            zs.append(p.z)
    if not xs:
        return (-14.0, 14.0, -11.0, 11.0, 0.0, 80.0)
    return (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs))


def apply_facade_world_uv(bpy, obj, *, bounds=None, uv_name="FacadeUV"):
    """Project one shared world UV onto a mass (front/right/rear/left by normal).

    Prevents per-object local AABB UV that stretches each mass differently and
    makes curtain grids look chaotic across tower/podium.
    """
    from mathutils import Vector

    if obj is None or obj.type != "MESH":
        return obj
    mesh = obj.data
    uv = mesh.uv_layers.get(uv_name) or mesh.uv_layers.new(name=uv_name)
    uv.active_render = True
    if bounds is None:
        bounds = main_mass_world_bounds(bpy, [obj])
    min_x, max_x, min_y, max_y, min_z, max_z = bounds
    span_x = max(max_x - min_x, 1e-3)
    span_y = max(max_y - min_y, 1e-3)
    span_z = max(max_z - min_z, 1e-3)
    mw = obj.matrix_world
    for face in mesh.polygons:
        # Face normal in world for elevation pick.
        n = (mw.to_3x3() @ face.normal).normalized()
        if abs(n.y) >= abs(n.x):
            side = 0 if n.y < 0 else 2  # front / rear
        else:
            side = 1 if n.x > 0 else 3  # right / left
        for li in face.loop_indices:
            v = mw @ mesh.vertices[mesh.loops[li].vertex_index].co
            if side == 0:
                u = (v.x - min_x) / span_x
            elif side == 1:
                u = (v.y - min_y) / span_y
            elif side == 2:
                u = (max_x - v.x) / span_x
            else:
                u = (max_y - v.y) / span_y
            uv.data[li].uv = (u, (v.z - min_z) / span_z)
    return obj


def assign_elevation_materials(bpy, obj, mats_by_side):
    """mats_by_side: [front, right, rear, left] materials (len 1..4)."""
    if obj is None or obj.type != "MESH" or not mats_by_side:
        return obj
    from mathutils import Vector

    mesh = obj.data
    mesh.materials.clear()
    slots = []
    for mat in mats_by_side:
        mesh.materials.append(mat)
        slots.append(len(mesh.materials) - 1)
    mw = obj.matrix_world
    for face in mesh.polygons:
        n = (mw.to_3x3() @ face.normal).normalized()
        if abs(n.y) >= abs(n.x):
            si = 0 if n.y < 0 else 2
        else:
            si = 1 if n.x > 0 else 3
        face.material_index = slots[min(si, len(slots) - 1)]
    return obj
