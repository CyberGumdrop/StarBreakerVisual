"""Thicken open game surfaces and remesh the resulting solids for slicing."""

from array import array
from itertools import chain
from struct import pack, unpack
import sys

import bmesh
import bpy


def read_mesh(path):
    with open(path, "rb") as source:
        vertex_count, triangle_count = unpack("<II", source.read(8))
        coords = array("f")
        indices = array("I")
        coords.fromfile(source, 3 * vertex_count)
        indices.fromfile(source, 3 * triangle_count)
    if sys.byteorder != "little":
        coords.byteswap()
        indices.byteswap()
    vertices = list(zip(coords[0::3], coords[1::3], coords[2::3]))
    triangles = list(zip(indices[0::3], indices[1::3], indices[2::3]))
    mesh = bpy.data.meshes.new("Print mesh")
    mesh.from_pydata(vertices, [], triangles)
    mesh.validate()
    return mesh


def write_mesh(mesh, path):
    mesh.calc_loop_triangles()
    coords = array("f", chain.from_iterable(vertex.co for vertex in mesh.vertices))
    indices = array("I", chain.from_iterable(triangle.vertices for triangle in mesh.loop_triangles))
    if sys.byteorder != "little":
        coords.byteswap()
        indices.byteswap()
    with open(path, "wb") as result:
        result.write(pack("<II", len(mesh.vertices), len(mesh.loop_triangles)))
        coords.tofile(result)
        indices.tofile(result)


def add_object(mesh):
    obj = bpy.data.objects.new(mesh.name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.select_set(True)
    return obj


def open_island_faces(topology):
    # Only islands containing non-manifold edges need walls. Traverse from
    # those edges so large groups of already closed parts can stay untouched.
    open_faces = {
        face for edge in topology.edges if not edge.is_manifold for face in edge.link_faces
    }
    pending = list(open_faces)
    while pending:
        face = pending.pop()
        for edge in face.edges:
            for neighbor in edge.link_faces:
                if neighbor not in open_faces:
                    open_faces.add(neighbor)
                    pending.append(neighbor)
    return open_faces


def thicken_open_surfaces(mesh, thickness):
    topology = bmesh.new()
    topology.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(topology, faces=list(topology.faces))
    open_faces = open_island_faces(topology)
    if 0 < len(open_faces) < len(topology.faces):
        surfaces = bmesh.new()
        vertices = {}
        for face in topology.faces:
            if face not in open_faces:
                continue
            for vertex in face.verts:
                if vertex not in vertices:
                    vertices[vertex] = surfaces.verts.new(vertex.co)
            surfaces.faces.new([vertices[vertex] for vertex in face.verts])
        open_mesh = bpy.data.meshes.new("Open surfaces")
        surfaces.to_mesh(open_mesh)
        surfaces.free()
        bmesh.ops.delete(topology, geom=list(open_faces), context="FACES")
    else:
        open_mesh = mesh if open_faces else None
    topology.to_mesh(mesh)
    topology.free()

    obj = add_object(mesh)
    if open_mesh is None:
        return obj

    panels = obj if open_mesh == mesh else add_object(open_mesh)
    bpy.context.view_layer.objects.active = panels
    walls = panels.modifiers.new("Print walls", "SOLIDIFY")
    walls.thickness = thickness
    # Open sheets do not always have a consistently defined inside.
    walls.offset = 0
    bpy.ops.object.modifier_apply(modifier=walls.name)
    if panels != obj:
        bpy.context.view_layer.objects.active = obj
        with bpy.context.temp_override(selected_editable_objects=[obj, panels]):
            bpy.ops.object.join()
    return obj


def prepare(source, result, thickness, voxel_size):
    obj = thicken_open_surfaces(read_mesh(source), thickness)
    bpy.context.view_layer.objects.active = obj
    obj.data.remesh_voxel_size = voxel_size
    # Limit simplification around panel edges and small curved features.
    obj.data.remesh_voxel_adaptivity = 0.03
    if bpy.ops.object.voxel_remesh() != {"FINISHED"} or not obj.data.polygons:
        raise ValueError("No faces survived remeshing. Try a smaller wall thickness.")
    write_mesh(obj.data, result)


if __name__ == "__main__":
    source, result, thickness, voxel_size = sys.argv[sys.argv.index("--") + 1:]
    try:
        prepare(source, result, float(thickness), float(voxel_size))
    except Exception as error:
        print(f"PRINT_PREPARATION_ERROR: {error}", file=sys.stderr, flush=True)
        raise
