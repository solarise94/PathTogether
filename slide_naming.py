"""TIFF display names based on independent channels, shared by all imports.

Only names change: image bytes, OME metadata, storage paths and source names
remain intact. RGB/YCbCr samples and T/Z stacks are not independent channels.
"""
from __future__ import annotations

import re

_TIFF_SUFFIX = re.compile(r"\.(?:ome\.)?tiff?$", re.IGNORECASE)


def canonical_tiff_name(path, filename):
    """Read metadata only; return None for a non-TIFF name or unknown axes.

    Invalid/unreadable TIFF raises to the caller; it must not guess a suffix.
    Main-series selection matches the viewer (spatial area, then levels).
    """
    match = _TIFF_SUFFIX.search(filename or "")
    if match is None:
        return None
    import tifffile
    from slide_io import TiffFileSlide

    with tifffile.TiffFile(path) as tf:
        series = max(tf.series, key=TiffFileSlide._series_score)
        axes, shape = series.axes or "", series.shape
        if "X" not in axes or "Y" not in axes:
            return None
        # Q/I are unspecified pages, not verified channels. Leave their names
        # alone rather than treating a multipage stack as multicolor.
        if any(a not in "XYZTCS" and int(n) > 1
               for a, n in zip(axes, shape)):
            return None
        count = int(shape[axes.index("C")]) if "C" in axes else 1
        if "S" in axes:
            samples = int(shape[axes.index("S")])
            photometric = int(series.pages[0].photometric)
            if photometric not in (2, 6):  # RGB / YCbCr are color samples
                count = max(count, samples)
        suffix = ".ome.tif" if count > 1 else ".tif"
    stem = filename[:match.start()] or "slide"
    # Keep the source filename's 255-byte boundary when adding '.ome'.
    stem = stem.encode("utf-8")[:255 - len(suffix)].decode("utf-8", "ignore")
    return stem + suffix


def normalize_default_tiff_name(slide_id, *, upload_root=None):
    """Normalize a default display name with CAS; preserve explicit renames.

    Source filename and physical data.<ext> remain immutable. The same helper
    serves publication and a one-time metadata backfill for existing assets.
    """
    import slide_storage
    import slide_store

    desc = slide_store.resolve_slide_id(slide_id)
    if desc is None or desc.asset_state not in ("staging", "ready"):
        return False
    original = desc.original_filename
    if not original or (desc.display_name and desc.display_name != original):
        return False
    if _TIFF_SUFFIX.search(original) is None:
        return False
    path = slide_storage.resolve_descriptor_path(desc, root=upload_root)
    canonical = canonical_tiff_name(path, original)
    if canonical is None or canonical == (desc.display_name or original):
        return False
    return slide_store.update_default_display_name(slide_id, original, canonical)
