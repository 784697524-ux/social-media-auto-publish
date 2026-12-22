"""Create an archive with UTF-8 names, symlinks and macOS executable bits."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import sys
import os
root=Path(sys.argv[1])
with ZipFile(sys.argv[2],"w",compression=ZIP_DEFLATED) as archive:
    for entry in sorted(root.rglob("*")):
        if any(s in entry.parts for s in (".DS_Store","__pycache__","cookies","logs",".venv","venv")):
            continue
        name=entry.relative_to(root.parent).as_posix()
        if entry.is_symlink():
            info=ZipInfo(name)
            info.create_system=3
            info.external_attr=entry.lstat().st_mode << 16
            archive.writestr(info,os.readlink(entry))
        elif entry.is_file():
            archive.write(entry,name)
