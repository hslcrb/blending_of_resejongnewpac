"""Partition geometry faces by preserved tile-local VWorld identifiers."""


def classify_feature(ids):
    """Return a feature ID for uniform faces, None for mixed faces."""
    values = tuple(ids)
    if len(values) < 3 or any(type(x) is not int or not 0 <= x <= 65535 for x in values):
        raise ValueError("A face needs at least three valid integer feature IDs")
    return values[0] if all(x == values[0] for x in values) else None


def partition_faces(faces):
    """Return source face indices grouped by feature without dropping mixed faces."""
    result = {}
    for index, ids in enumerate(faces):
        result.setdefault(classify_feature(ids), []).append(index)
    return result
