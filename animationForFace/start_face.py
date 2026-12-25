import sys
import importlib.util
import mimetypes
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path("blender/pipeline").resolve()))


class CachedSourceFinder:
    def find_spec(self, name, paths=None, target=None):
        if name.split(".", 1)[0] not in ("server", "face_lib"):
            return None

        for base in paths or sys.path:
            stem = Path(base).resolve() / name.rsplit(".", 1)[-1]
            candidates = (stem / "__init__.py", stem.with_suffix(".py"))
            for source in candidates:
                cached = Path(importlib.util.cache_from_source(str(source)))
                if cached.exists():
                    spec = importlib.util.spec_from_file_location(
                        name,
                        cached,
                        submodule_search_locations=[str(stem)] if source.name == "__init__.py" else None,
                    )
                    spec.origin = str(source)
                    return spec
        return None


sys.meta_path.insert(0, CachedSourceFinder())

from server.main import app
from fastapi.staticfiles import StaticFiles

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
app.mount("/", StaticFiles(directory="dist", html=True), name="studio")
uvicorn.run(app, host="127.0.0.1", port=5273)
