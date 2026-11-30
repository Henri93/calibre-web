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

"""The Press theme's two views of the library with real 3D books (WebXR, Immersive Web SDK; sources in /xr)."""

from flask import Blueprint, g, jsonify, render_template, request, url_for
from flask_babel import gettext as _

from . import calibre_db, config, db, pagecount
from .usermanagement import login_required_if_no_ano

library3d = Blueprint('library3d', __name__)

MAX_BOOKS = 600


@library3d.app_template_filter('press_thickness')
def press_thickness(book):
    """Thickness of a volume relative to the width of its cover, from its page count."""
    try:
        return pagecount.thickness(book)
    except Exception:       # never let a drawing detail break a page
        return 0.2


@library3d.route("/library3d")
@login_required_if_no_ano
def show_library3d():
    return render_template("_themes/press/library3d.html",
                           instance=config.config_calibre_web_title,
                           title=_("Books"))


@library3d.route("/library3d/books.json")
@login_required_if_no_ano
def list_library3d():
    """The newest books the current user may see, in the compact form the scene needs."""
    try:
        limit = max(1, min(MAX_BOOKS, int(request.args.get("limit", 240))))
    except ValueError:
        limit = 240
    books = (calibre_db.session.query(db.Books)
             .filter(calibre_db.common_filters())
             .order_by(db.Books.timestamp.desc())
             .limit(limit)
             .all())
    # this request is the one place that wants every book's page count at once
    g._press_page_files = -len(books)
    rows = []
    for book in books:
        stamp = book.last_modified.strftime("%Y%m%d%H%M%S") if book.last_modified else ""
        rows.append({
            "id": book.id,
            "title": book.title,
            "authors": [author.name.replace('|', ',') for author in book.authors],
            "series": book.series[0].name if book.series else "",
            "pages": pagecount.pages(book),
            "thickness": pagecount.thickness(book),
            "cover": url_for('web.get_cover', book_id=book.id, resolution='md', c=stamp),
            "url": url_for('web.show_book', book_id=book.id),
        })
    return jsonify(books=rows)
