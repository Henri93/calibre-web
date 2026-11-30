# -*- coding: utf-8 -*-

#  This file is part of the Calibre-Web (https://github.com/janeczku/calibre-web)
#    Copyright (C) 2026
#
#  This program is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful,
#  but WITHOUT ANY WARRANTY; without even the implied warranty of
#  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
#  GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License
#  along with this program. If not, see <http://www.gnu.org/licenses/>.

"""How many pages a book has, so that the Press theme can draw it as thick as it would be on a shelf.

Calibre libraries rarely store a page count, so it is derived, in this order:

1. Calibre's own count (table ``books_pages_link`` of newer Calibre versions), when the library has it.
2. The amount of text in the EPUB/KEPUB file, read from the archive's directory without unpacking it.
3. The number of pages of the PDF file.
4. A rough guess from the size of whatever format there is.

Results of 2 and 3 are remembered in ``press-pages.json`` in the settings directory; the library is
never written to.
"""

import json
import os
import threading
import time
import zipfile

from flask import g, has_request_context
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from . import calibre_db, config, constants, logger

log = logger.create()

# an EPUB page of prose is about 2000 bytes of XHTML (text plus its markup)
EPUB_BYTES_PER_PAGE = 2000
# other formats: bytes of file per page, only good enough to tell a novella from a doorstop
ROUGH_BYTES_PER_PAGE = {"KEPUB": 3000, "EPUB": 3000, "AZW3": 1700, "AZW": 1700, "MOBI": 1700, "KFX": 2800,
                        "FB2": 3200, "TXT": 2000, "RTF": 4000, "DOCX": 900, "HTMLZ": 1300, "LIT": 1500}
DEFAULT_PAGES = 280
MIN_PAGES, MAX_PAGES = 16, 2400
# files inspected per request; the remaining books of a page get the rough guess until the next request
FILES_PER_REQUEST = 60

_lock = threading.Lock()
_cache = None
_dirty = False
_saved_at = 0.0
_calibre_has_pages = None


def _cache_file():
    return os.path.join(constants.CONFIG_DIR, "press-pages.json")


def _load():
    global _cache
    if _cache is None:
        try:
            with open(_cache_file(), "r", encoding="utf-8") as handle:
                _cache = json.load(handle)
        except (OSError, ValueError):
            _cache = {}
    return _cache


def _save():
    global _dirty, _saved_at
    if not _dirty or time.time() - _saved_at < 3:
        return
    try:
        temporary = _cache_file() + ".tmp"
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(_cache, handle)
        os.replace(temporary, _cache_file())
        _dirty = False
        _saved_at = time.time()
    except OSError as error:
        log.debug("page counts could not be saved: %s", error)


def _clamp(pages):
    return int(max(MIN_PAGES, min(MAX_PAGES, round(pages))))


def _from_calibre(book_id):
    """The count Calibre itself maintains, if this library has one."""
    global _calibre_has_pages
    if _calibre_has_pages is False:
        return None
    try:
        row = calibre_db.session.execute(text("SELECT pages FROM books_pages_link WHERE book = :id"),
                                         {"id": book_id}).first()
        _calibre_has_pages = True
        return int(row[0]) if row and row[0] and int(row[0]) > 0 else None
    except SQLAlchemyError:
        calibre_db.session.rollback()
        _calibre_has_pages = False
        return None
    except (TypeError, ValueError):
        return None


def _epub_pages(path):
    with zipfile.ZipFile(path) as archive:
        size = sum(item.file_size for item in archive.infolist()
                   if item.filename.lower().endswith((".xhtml", ".html", ".htm")))
    return size / EPUB_BYTES_PER_PAGE if size else None


def _pdf_pages(path):
    from pypdf import PdfReader
    return len(PdfReader(path, strict=False).pages)


def _rough(book):
    best = None
    for data in book.data:
        per_page = ROUGH_BYTES_PER_PAGE.get(data.format.upper())
        if per_page and data.uncompressed_size:
            pages = data.uncompressed_size / per_page
            best = pages if best is None else min(best, pages)     # pictures only ever add bytes
    return _clamp(best) if best else DEFAULT_PAGES


def _budget():
    """Whether another file may be opened for the request that is being served."""
    if not has_request_context():
        return True
    used = getattr(g, "_press_page_files", 0)
    if used >= FILES_PER_REQUEST:
        return False
    g._press_page_files = used + 1
    return True


def pages(book):
    """Number of pages of a db.Books row; always an answer, exact when the library or the file tells."""
    global _dirty
    counted = _from_calibre(book.id)
    if counted:
        return _clamp(counted)
    formats = {data.format.upper(): data for data in book.data}
    source = next((formats[name] for name in ("EPUB", "KEPUB", "PDF") if name in formats), None)
    if source is None or config.config_use_google_drive:
        return _rough(book)
    key = "{}:{}:{}".format(book.id, source.format.upper(), source.uncompressed_size)
    with _lock:
        cache = _load()
        if key in cache:
            return cache[key]
        if not _budget():
            return _rough(book)
        path = os.path.join(config.get_book_path(), book.path, source.name + "." + source.format.lower())
        try:
            found = _pdf_pages(path) if source.format.upper() == "PDF" else _epub_pages(path)
        except Exception as error:      # a damaged or missing file must never break a page of the library
            log.debug("no page count from %s: %s", path, error)
            found = None
        result = _clamp(found) if found else _rough(book)
        cache[key] = result
        _dirty = True
        _save()
        return result


def thickness(book):
    """Thickness of the book as a fraction of the width of its cover (a 15 cm wide volume).

    Paper is about 0.055 mm per page, the two boards add 4 mm.
    """
    millimetres = pages(book) * 0.055 + 4
    return round(max(0.045, min(0.42, millimetres / 150)), 3)
