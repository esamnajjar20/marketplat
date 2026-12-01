#!/usr/bin/env python3
"""cleanup-unimportant.py — يجد الملفات غير المهمة وينقلها (أو يحذفها) بأمان.

الوضع الافتراضي DRY-RUN: يعرض الخطة فقط ولا يلمس أي ملف.
  python3 tools/cleanup-unimportant.py                  # عرض الخطة
  python3 tools/cleanup-unimportant.py --apply          # نقل إلى سلة خارج المشروع
  python3 tools/cleanup-unimportant.py --apply --build-outputs   # + dist/.next/coverage...
  python3 tools/cleanup-unimportant.py --apply --delete --yes    # حذف نهائي (بلا سلة)
  python3 tools/cleanup-unimportant.py --restore ../marketplat.cleanup-trash/<تاريخ>

الفئات (لا يوجد أي تخمين لـ"كود ميت"):
  junk      .DS_Store, Thumbs.db, *.orig, *.rej, *.swp, *~, *.bak*, *.tmp, *.log ...
  reports   تقارير الجذر القديمة -> تُنقل إلى docs/archive/root (إن لم يُشر إليها أي ملف)
  oneoff    سكربتات تنظيف نُفذت سابقًا (CLEANUP-DEAD-FILES.sh) إن اختفت أهدافها
  build     (اختياري --build-outputs) dist, .next, coverage, .turbo, .expo, playwright-report, test-results
  empty     مجلدات فارغة

حماية: لا يلمس .git ولا node_modules ولا package-lock.json ولا pnpm-lock.yaml، ولا أي ملف
تُشير إليه ملفات أخرى (حراسة المراجع). السلة تحفظ المسارات الأصلية مع manifest.json للاستعادة.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NEVER_ENTER = {".git", "node_modules"}
JUNK_PATTERNS = [".DS_Store", "Thumbs.db", "desktop.ini", "*.orig", "*.rej", "*.swp", "*.swo",
                 "*~", "*.bak", "*.bak.*", "*.tmp", "npm-debug.log*", "yarn-error.log*", "*.log"]
BUILD_DIRS = {"dist", ".next", "coverage", ".turbo", ".expo", "playwright-report", "test-results", ".nyc_output"}
# تقارير الجذر التاريخية. تُنقل فقط إن لم يُشر إليها أي ملف آخر.
ROOT_REPORTS = ["README_CACHE_UPDATE_AR.md", "README_LOADING_UPDATE_AR.md", "README_MARKETPL_UIUX_AR.md",
                "README_VALIDATION_UPDATE_AR.md", "REMEDIATION-REPORT-AR.md", "RENDER_UNIFICATION_README_AR.md",
                "TS-MIGRATION.md", "OFFLINE_SYSTEM_PHASE1_INVENTORY.md"]
REPORTS_DEST = Path("docs/archive/root")
# ملفات لا تُحسب مراجع عند حراسة المراجع (أدوات التنظيف نفسها وأرشيف التقارير).
REF_IGNORE = ("docs/archive/", "docs/CLEANUP_REPORT", "tools/reorganize_cleanup.py", "tools/cleanup-unimportant.py", "docs/maps/")
TEXT_EXT = {".md", ".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".py", ".sh", ".go", ".toml", ".txt", ".mdx"}
PROTECTED_NAMES = {"package-lock.json", "pnpm-lock.yaml", "go.sum"}


def rel(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


def size_of(p: Path) -> int:
    if p.is_file():
        return p.stat().st_size
    return sum(f.stat().st_size for f in p.rglob("*") if f.is_file())


def human(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f}{unit}" if unit == "B" else f"{n:.1f}{unit}"
        n /= 1024
    return f"{n}B"


def walk():
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in NEVER_ENTER]
        yield Path(dirpath), dirnames, filenames


def find_junk() -> list[Path]:
    out = []
    for d, _, files in walk():
        for name in files:
            if d == ROOT and name.startswith("-"):  # ملفات شاردة ناتجة عن أمر shell خاطئ (مثل "-f")
                out.append(d / name)
                continue
            if name in PROTECTED_NAMES:
                continue
            if any(fnmatch.fnmatch(name, pat) for pat in JUNK_PATTERNS):
                out.append(d / name)
    return out


def find_build() -> list[Path]:
    out = []
    for d, dirnames, _ in walk():
        for name in list(dirnames):
            if name in BUILD_DIRS:
                out.append(d / name)
                dirnames.remove(name)  # لا تنزل داخله
    return out


def referenced_elsewhere(target: Path, names: set[str]) -> list[str]:
    """مراجع نصية لاسم الملف من ملفات أخرى (باستثناء REF_IGNORE)."""
    hits = []
    for d, _, files in walk():
        for fname in files:
            p = d / fname
            r = rel(p)
            if p == target or r.startswith(REF_IGNORE) or p.suffix not in TEXT_EXT:
                continue
            try:
                if p.stat().st_size > 2_000_000:
                    continue
                text = p.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if any(n in text for n in names):
                hits.append(r)
                if len(hits) >= 3:
                    return hits
    return hits


def find_reports() -> tuple[list[tuple[Path, Path]], list[tuple[Path, list[str]]]]:
    moves, kept = [], []
    for name in ROOT_REPORTS:
        p = ROOT / name
        if not p.exists():
            continue
        refs = referenced_elsewhere(p, {name})
        if refs:
            kept.append((p, refs))
        else:
            moves.append((p, ROOT / REPORTS_DEST / name))
    return moves, kept


def find_oneoff() -> list[Path]:
    script = ROOT / "CLEANUP-DEAD-FILES.sh"
    if not script.exists():
        return []
    targets = [ln.split()[2] for ln in script.read_text(encoding="utf-8").splitlines() if ln.startswith("rm ")]
    return [script] if all(not (ROOT / t).exists() for t in targets) else []


def find_empty_dirs(skip: set[Path]) -> list[Path]:
    out = []
    for d, _, _ in sorted(walk(), key=lambda t: len(t[0].parts), reverse=True):
        if d == ROOT or any(s == d or s in d.parents for s in skip):
            continue
        try:
            if not any(d.iterdir()):
                out.append(d)
        except OSError:
            pass
    return out


def send_to_trash(path: Path, trash: Path, manifest: list[dict]) -> None:
    dest = trash / rel(path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(path), str(dest))
    manifest.append({"from": rel(path), "to": rel_trash(dest, trash)})


def rel_trash(dest: Path, trash: Path) -> str:
    return dest.relative_to(trash).as_posix()


def restore(trash: Path) -> int:
    manifest = json.loads((trash / "manifest.json").read_text(encoding="utf-8"))
    restored = 0
    for item in manifest:
        src, dst = trash / item["to"], ROOT / item["from"]
        if item.get("kind") == "moved":
            src, dst = ROOT / item["to"], ROOT / item["from"]
        if not src.exists():
            print(f"  skip (missing): {item['from']}")
            continue
        if dst.exists():
            print(f"  skip (exists):  {item['from']}")
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        restored += 1
    print(f"restored {restored} item(s)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="نفّذ فعليًا (الافتراضي: عرض فقط)")
    ap.add_argument("--build-outputs", action="store_true", help="أدرج dist/.next/coverage... (قابلة لإعادة التوليد)")
    ap.add_argument("--delete", action="store_true", help="حذف نهائي بدل السلة (يتطلب --apply --yes)")
    ap.add_argument("--yes", action="store_true", help="تأكيد الحذف النهائي")
    ap.add_argument("--restore", metavar="TRASH_DIR", help="استعادة من سلة سابقة")
    args = ap.parse_args()

    if args.restore:
        return restore(Path(args.restore).resolve())
    if args.delete and not (args.apply and args.yes):
        print("--delete يتطلب --apply --yes", file=sys.stderr)
        return 2

    junk = find_junk()
    build = find_build() if args.build_outputs else []
    moves, kept = find_reports()
    oneoff = find_oneoff()
    trash_targets = junk + build + oneoff
    empty = find_empty_dirs(set(build))

    def show(title: str, items: list[Path]) -> None:
        print(f"\n[{title}] {len(items)}")
        for p in items[:40]:
            print(f"  {rel(p)}  ({human(size_of(p)) if p.exists() else '-'})")
        if len(items) > 40:
            print(f"  ... و{len(items) - 40} أخرى")

    print(f"المشروع: {ROOT}\nالوضع: {'APPLY' + (' + DELETE' if args.delete else ' (سلة)') if args.apply else 'DRY-RUN (لن يُغيَّر شيء)'}")
    show("junk", junk)
    print(f"\n[reports -> {REPORTS_DEST}] {len(moves)}")
    for src, _ in moves:
        print(f"  {rel(src)}  ({human(size_of(src))})")
    for p, refs in kept:
        print(f"  احتُفظ به لأن ملفات أخرى تشير إليه: {rel(p)} <- {', '.join(refs)}")
    show("oneoff", oneoff)
    if args.build_outputs:
        show("build", build)
    print(f"\n[empty dirs] {len(empty)}")
    for p in empty[:40]:
        print(f"  {rel(p)}/")

    total = sum(size_of(p) for p in trash_targets if p.exists())
    print(f"\nالحجم المحرَّر: {human(total)} | ملفات للنقل للأرشيف: {len(moves)} | مجلدات فارغة: {len(empty)}")
    if not args.apply:
        print("\nلم يُنفَّذ شيء. أضف --apply للتنفيذ.")
        return 0

    manifest: list[dict] = []
    if args.delete:
        for p in trash_targets:
            shutil.rmtree(p) if p.is_dir() else p.unlink()
    else:
        trash = ROOT.parent / f"{ROOT.name}.cleanup-trash" / time.strftime("%Y%m%d-%H%M%S")
        trash.mkdir(parents=True, exist_ok=True)
        for p in trash_targets:
            if p.exists():
                send_to_trash(p, trash, manifest)
    for src, dst in moves:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        manifest.append({"from": rel(src), "to": rel(dst), "kind": "moved"})
    for d in empty:
        # أزل المجلد ثم أي أب أصبح فارغًا بعده (حتى الجذر دون لمسه).
        cur = d
        while cur != ROOT and cur.exists():
            try:
                cur.rmdir()
            except OSError:
                break
            cur = cur.parent
    if not args.delete:
        (trash / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nتم. السلة: {trash}\nللاستعادة: python3 tools/cleanup-unimportant.py --restore {trash}")
    else:
        print("\nتم الحذف النهائي.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
