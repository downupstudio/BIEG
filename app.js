(() => {
  'use strict';

  const INDEX_URL = 'teksty/index.json';
  const THEME_KEY = 'bieg-theme';

  const PL_MAP = {
    ą: 'a',
    ć: 'c',
    ę: 'e',
    ł: 'l',
    ń: 'n',
    ó: 'o',
    ś: 's',
    ź: 'z',
    ż: 'z'
  };

  const state = {
    posts: [],
    postsBySlug: new Map(),
    tree: { name: '', slug: '', path: '', count: 0, children: new Map() },
    foldersByPath: new Map(),
    expandedFolders: new Set(),
    initializedExpand: false,
    searchQuery: '',
    lastFeedHash: '#/',
    loaded: false,
    error: ''
  };

  const el = {
    navToggle: document.getElementById('nav-toggle'),
    themeToggle: document.getElementById('theme-toggle'),
    sidebar: document.getElementById('sidebar'),
    searchInput: document.getElementById('search-input'),
    folderTree: document.getElementById('folder-tree'),
    sidebarStats: document.getElementById('sidebar-stats'),
    viewFeed: document.getElementById('view-feed'),
    feedBreadcrumb: document.getElementById('feed-breadcrumb'),
    feedTitle: document.getElementById('feed-title'),
    feedSubtitle: document.getElementById('feed-subtitle'),
    postList: document.getElementById('post-list'),
    viewPost: document.getElementById('view-post'),
    postBreadcrumb: document.getElementById('post-breadcrumb'),
    postMeta: document.getElementById('post-meta'),
    postTitle: document.getElementById('post-title'),
    postContent: document.getElementById('post-content'),
    postBack: document.getElementById('post-back'),
    statusBox: document.getElementById('status-box')
  };

  function stripAccents(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[ąćęłńóśźż]/g, (ch) => PL_MAP[ch] || ch)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function slugifySegment(value) {
    return stripAccents(value)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const compact = trimmed.toLowerCase().replace(/[\s\u0000-\u001f]/g, '');
    if (
      compact.startsWith('javascript:') ||
      compact.startsWith('vbscript:') ||
      compact.startsWith('data:')
    ) {
      return '';
    }
    return trimmed;
  }

  function parseCustomImageTag(raw) {
    const match = String(raw || '').trim().match(/^<zdj[eę]cie\s*=\s*(?:"([^"]+)"|'([^']+)'|([^>\s]+))(?:\s+(?:opis|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'))?\s*\/?>$/i);
    if (!match) return null;
    const rawUrl = (match[1] || match[2] || match[3] || '').trim();
    const safe = safeUrl(rawUrl);
    if (!safe) return null;
    const caption = (match[4] !== undefined ? match[4] : (match[5] || '')).trim();
    return { url: safe, caption };
  }

  function encodePath(path) {
    return path.split('/').map(encodeURIComponent).join('/');
  }

  function resolveEntryPath(entry) {
    const raw = typeof entry === 'string'
      ? entry
      : (entry && typeof entry === 'object' ? (entry.file || entry.path || '') : '');
    const cleaned = String(raw)
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/^\.\//, '');
    if (!cleaned) return '';
    return cleaned.startsWith('teksty/') ? cleaned : `teksty/${cleaned}`;
  }

  function polishPlural(count, one, few, many) {
    if (count === 1) return one;
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
      return few;
    }
    return many;
  }

  function titleFromFilename(filePath) {
    const name = filePath.split('/').pop().replace(/\.txt$/i, '');
    const spaced = name.replace(/[-_]+/g, ' ').trim();
    if (!spaced) return 'Bez tytułu';
    return spaced.charAt(0).toUpperCase() + spaced.slice(1);
  }

  function parseDate(raw) {
    const value = String(raw || '').trim();
    if (!value) return { label: '', sort: 0 };

    const pad = (n) => String(n).padStart(2, '0');
    const makeValid = (y, m, d) => {
      if (m < 1 || m > 12 || d < 1 || d > 31) return null;
      const dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
        return null;
      }
      return {
        label: `${y}-${pad(m)}-${pad(d)}`,
        sort: dt.getTime()
      };
    };

    let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
      const valid = makeValid(Number(match[1]), Number(match[2]), Number(match[3]));
      if (valid) return valid;
    }

    match = value.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (match) {
      const valid = makeValid(Number(match[3]), Number(match[2]), Number(match[1]));
      if (valid) return valid;
    }

    return { label: value, sort: 0 };
  }

  function parseMeta(rawText, filePath) {
    const normalized = String(rawText || '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u0000/g, '');

    const lines = normalized.split('\n');
    const meta = {};
    const keyMap = {
      tytul: 'title',
      'tytuł': 'title',
      data: 'date',
      folder: 'folder',
      opis: 'description'
    };
    const headerRe = /^<([a-zA-ZąćęłńóśźżĄĆĘŁŃÓŚŹŻ]+)\s*=\s*(.*)>$/;

    let bodyStart = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        bodyStart = i + 1;
        continue;
      }
      const match = trimmed.match(headerRe);
      if (!match) {
        bodyStart = i;
        break;
      }
      const mapped = keyMap[match[1].toLowerCase()];
      if (!mapped) {
        bodyStart = i;
        break;
      }
      meta[mapped] = match[2].trim();
      bodyStart = i + 1;
    }

    const body = lines.slice(bodyStart).join('\n').trim();
    const rawFolder = meta.folder || '';
    const folderSegments = rawFolder
      .split('/')
      .map((part) => part.trim())
      .filter(Boolean);

    const safeSegments = [];
    const safeSlugs = [];
    for (let i = 0; i < folderSegments.length; i += 1) {
      const slug = slugifySegment(folderSegments[i]);
      if (slug) {
        safeSegments.push(folderSegments[i]);
        safeSlugs.push(slug);
      }
    }

    const parsedDate = parseDate(meta.date);
    const title = meta.title || titleFromFilename(filePath);
    const excerpt = meta.description || buildExcerpt(body);
    const folderPath = safeSlugs.join('/');
    const baseSlugSource = filePath.replace(/^teksty\//, '').replace(/\.txt$/i, '');
    const baseSlug = baseSlugSource
      .split('/')
      .map(slugifySegment)
      .filter(Boolean)
      .join('-') || 'wpis';

    return {
      filePath,
      baseSlug,
      slug: baseSlug,
      title,
      dateLabel: parsedDate.label,
      dateSort: parsedDate.sort,
      folderSegments: safeSegments,
      folderSlugs: safeSlugs,
      folderPath,
      folderDisplay: safeSegments.join(' / '),
      excerpt,
      body,
      searchText: stripAccents(`${title} ${excerpt} ${safeSegments.join(' ')} ${body}`)
    };
  }

  function buildExcerpt(body) {
    if (!body) return '';
    const withoutCode = body.replace(/```[\s\S]*?```/g, ' ');
    const lines = withoutCode.split('\n');
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) {
        if (kept.length > 0) break;
        continue;
      }
      if (/^#{1,4}\s+/.test(line)) continue;
      if (/^(\s*[-*_]\s*){3,}$/.test(line)) continue;
      if (/^!\[[^\]]*\]\([^)]+\)$/.test(line)) continue;
      if (parseCustomImageTag(line)) continue;
      kept.push(
        line
          .replace(/^>\s?/, '')
          .replace(/^[-*]\s+/, '')
          .replace(/^\d+\.\s+/, '')
      );
    }

    const plain = kept
      .join(' ')
      .replace(/<zdj[eę]cie\s*=\s*(?:"[^"]*"|'[^']*'|[^>\s]+)(?:\s+(?:opis|alt)\s*=\s*(?:"[^"]*"|'[^']*'))?\s*\/?>/gi, '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    if (plain.length <= 190) return plain;
    const cut = plain.slice(0, 190);
    const spaceIndex = cut.lastIndexOf(' ');
    return `${(spaceIndex > 120 ? cut.slice(0, spaceIndex) : cut).trim()}…`; }  function formatEmphasis(escaped) { let out = escaped.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>'); out = out.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>'); out = out.replace(/(^\vert{}[^*])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?!\*)/g, '$1<em>$2</em>'); return out; }  function parseInline(raw) { const tokens = []; const stash = (html) => { const id = tokens.length; tokens.push(html); return `\u0000B${id}\u0000`;
    };

    let text = raw.replace(/`([^`\n]+)`/g, (_, code) => {
      return stash(`<code>${escapeHtml(code)}</code>`);
    });

    text = text.replace(/<zdj[eę]cie\s*=\s*(?:"([^"]+)"|'([^']+)'|([^>\s]+))(?:\s+(?:opis|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'))?\s*\/?>/gi, (full, u1, u2, u3, c1, c2) => {
      const safe = safeUrl(u1 || u2 || u3 || '');
      if (!safe) return full;
      const alt = (c1 !== undefined ? c1 : (c2 || '')).trim();
      return stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" loading="lazy" referrerpolicy="no-referrer">`);
    });

    text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (full, alt, url) => {
      const safe = safeUrl(url);
      if (!safe) return full;
      return stash(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt.trim())}" loading="lazy">`);
    });

    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (full, label, url) => {
      const safe = safeUrl(url);
      if (!safe) return full;
      const isExternal = /^https?:\/\//i.test(safe);
      const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      return stash(`<a href="${escapeHtml(safe)}"${attrs}>${formatEmphasis(escapeHtml(label))}</a>`);
    });

    text = formatEmphasis(escapeHtml(text));

    let prev;
    let guard = 0;
    do {
      prev = text;
      text = text.replace(/\u0000B(\d+)\u0000/g, (_, id) => {
        const idx = Number(id);
        return Number.isInteger(idx) && tokens[idx] !== undefined ? tokens[idx] : '';
      });
      guard += 1;
    } while (text !== prev && guard < 10);

    return text;
  }

  function isBlockStart(line) {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('```')) return true;
    if (/^(\s*[-*_]\s*){3,}$/.test(trimmed)) return true;
    if (/^#{1,4}\s+/.test(trimmed)) return true;
    if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) return true;
    if (parseCustomImageTag(trimmed)) return true;
    if (/^>/.test(trimmed)) return true;
    if (/^[-*]\s+/.test(trimmed)) return true;
    if (/^\d+\.\s+/.test(trimmed)) return true;
    return false;
  }

  function renderMarkdown(body) {
    if (!body) return '';
    const lines = body.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      if (trimmed.startsWith('```')) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      if (/^(\s*[-*_]\s*){3,}$/.test(trimmed)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.max(2, headingMatch[1].length);
        out.push(`<h${level}>${parseInline(headingMatch[2].trim())}</h${level}>`);
        i += 1;
        continue;
      }

      const customImage = parseCustomImageTag(trimmed);
      if (customImage) {
        const imgHtml = `<img src="${escapeHtml(customImage.url)}" alt="${escapeHtml(customImage.caption)}" loading="lazy" referrerpolicy="no-referrer">`;
        if (customImage.caption) {
          out.push(`<figure>${imgHtml}<figcaption>${escapeHtml(customImage.caption)}</figcaption></figure>`);
        } else {
          out.push(imgHtml);
        }
        i += 1;
        continue;
      }

      const imageMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imageMatch) {
        const alt = imageMatch[1].trim();
        const safe = safeUrl(imageMatch[2]);
        if (safe) {
          const imgHtml = `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" loading="lazy">`;
          if (alt) {
            out.push(`<figure>${imgHtml}<figcaption>${escapeHtml(alt)}</figcaption></figure>`);
          } else {
            out.push(imgHtml);
          }
          i += 1;
          continue;
        }
      }

      if (/^>/.test(trimmed)) {
        const quoteParagraphs = [];
        let current = [];
        while (i < lines.length && /^>/.test(lines[i].trim())) {
          const content = lines[i].trim().replace(/^>\s?/, '');
          if (!content) {
            if (current.length > 0) {
              quoteParagraphs.push(current);
              current = [];
            }
          } else {
            current.push(content);
          }
          i += 1;
        }
        if (current.length > 0) quoteParagraphs.push(current);
        const inner = quoteParagraphs
          .map((para) => `<p>${para.map(parseInline).join('<br>')}</p>`)
          .join('');
        out.push(`<blockquote>${inner}</blockquote>`);
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
          i += 1;
        }
        out.push(`<ul>${items.map((item) => `<li>${parseInline(item)}</li>`).join('')}</ul>`);
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
          i += 1;
        }
        out.push(`<ol>${items.map((item) => `<li>${parseInline(item)}</li>`).join('')}</ol>`);
        continue;
      }

      const paraLines = [];
      while (i < lines.length && !isBlockStart(lines[i])) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      if (paraLines.length === 0) {
        paraLines.push(trimmed);
        i += 1;
      }
      out.push(`<p>${paraLines.map(parseInline).join('<br>')}</p>`);
    }

    return out.join('\n');
  }

  function buildTree(posts) {
    const root = { name: '', slug: '', path: '', count: 0, children: new Map() };
    const foldersByPath = new Map();

    posts.forEach((post) => {
      root.count += 1;
      let node = root;
      let runningPath = '';

      for (let i = 0; i < post.folderSlugs.length; i += 1) {
        const slug = post.folderSlugs[i];
        const name = post.folderSegments[i];
        runningPath = runningPath ? `${runningPath}/${slug}` : slug;

        if (!node.children.has(slug)) {
          const child = {
            name,
            slug,
            path: runningPath,
            count: 0,
            children: new Map()
          };
          node.children.set(slug, child);
          foldersByPath.set(runningPath, child);
        }

        node = node.children.get(slug);
        node.count += 1;
      }
    });

    return { root, foldersByPath };
  }

  function ensureAncestorsExpanded(folderPath) {
    if (!folderPath) return;
    const parts = folderPath.split('/');
    let running = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      running = running ? `${running}/${parts[i]}` : parts[i];
      state.expandedFolders.add(running);
    }
  }

  function getBreadcrumbTrail(folderPath) {
    if (!folderPath) return [];
    const parts = folderPath.split('/');
    const trail = [];
    let running = '';
    for (let i = 0; i < parts.length; i += 1) {
      running = running ? `${running}/${parts[i]}` : parts[i];
      const node = state.foldersByPath.get(running);
      trail.push({
        name: node ? node.name : parts[i],
        path: running
      });
    }
    return trail;
  }

  function renderBreadcrumb(container, folderPath, includeLastAsLink) {
    if (!folderPath) {
      container.innerHTML = '';
      return;
    }

    const trail = getBreadcrumbTrail(folderPath);
    const items = ['<a href="#/">Główny feed</a>'];
    trail.forEach((step, idx) => {
      const isLast = idx === trail.length - 1;
      if (isLast && !includeLastAsLink) {
        items.push(`<span>${escapeHtml(step.name)}</span>`);
      } else {
        items.push(`<a href="#/folder/${encodePath(step.path)}">${escapeHtml(step.name)}</a>`);
      }
    });

    container.innerHTML = items.join('<span class="breadcrumb-sep">/</span>');
  }

  function renderTreeChildren(childrenMap, activeFolder) {
    const sorted = Array.from(childrenMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' })
    );
    if (sorted.length === 0) return '';

    return sorted.map((node) => {
      const hasChildren = node.children.size > 0;
      const isExpanded = state.expandedFolders.has(node.path);
      const isActive = activeFolder === node.path;

      const toggleHtml = hasChildren
        ? `<button type="button" class="tree-toggle" data-folder="${escapeHtml(node.path)}" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Zwiń' : 'Rozwiń'} ${escapeHtml(node.name)}">${isExpanded ? '▾' : '▸'}</button>`
        : '<span class="tree-spacer" aria-hidden="true"></span>';

      const childrenHtml = hasChildren && isExpanded
        ? `<ul class="tree-children">${renderTreeChildren(node.children, activeFolder)}</ul>`
        : '';

      return `
        <li class="tree-item">
          <div class="tree-row">
            ${toggleHtml}
            <a href="#/folder/${encodePath(node.path)}" class="tree-link${isActive ? ' is-active' : ''}">
              <span class="tree-name">${escapeHtml(node.name)}</span>
              <span class="tree-count">${node.count}</span>
            </a>
          </div>
          ${childrenHtml}
        </li>
      `;
    }).join('');
  }

  function renderSidebar(activeFolder, isAllActive) {
    const allItem = `
      <li class="tree-item">
        <div class="tree-row">
          <span class="tree-spacer" aria-hidden="true"></span>
          <a href="#/" class="tree-link${isAllActive ? ' is-active' : ''}">
            <span class="tree-name">Wszystkie wpisy</span>
            <span class="tree-count">${state.posts.length}</span>
          </a>
        </div>
      </li>
    `;

    el.folderTree.innerHTML = `<ul class="tree-list">${allItem}${renderTreeChildren(state.tree.children, activeFolder)}</ul>`;

    const postCount = state.posts.length;
    const folderCount = state.foldersByPath.size;
    el.sidebarStats.textContent = `${postCount} ${polishPlural(postCount, 'wpis', 'wpisy', 'wpisów')} · ${folderCount} ${polishPlural(folderCount, 'folder', 'foldery', 'folderów')}`;
  }

  function parseHash() {
    const raw = window.location.hash || '#/';
    const path = raw.startsWith('#') ? raw.slice(1) : raw;
    const cleaned = path.replace(/^\/+|\/+$/g, '');
    if (!cleaned) return { type: 'home', param: '' };

    const safeDecode = (segment) => {
      try {
        return decodeURIComponent(segment);
      } catch (e) {
        return segment;
      }
    };

    const parts = cleaned.split('/').map(safeDecode);
    if (parts[0] === 'folder' && parts.length > 1) {
      return {
        type: 'folder',
        param: parts.slice(1).map(slugifySegment).filter(Boolean).join('/')
      };
    }
    if (parts[0] === 'tekst' && parts.length > 1) {
      return {
        type: 'post',
        param: parts.slice(1).join('/')
      };
    }

    return { type: 'home', param: '' };
  }

  function showStatus(message, showBackLink) {
    el.viewFeed.hidden = true;
    el.viewPost.hidden = true;
    el.statusBox.hidden = false;
    const back = showBackLink ? ' <a href="#/">Wróć do głównego feedu</a>.' : '';
    el.statusBox.innerHTML = `${escapeHtml(message)}${back}`;
  }

  function renderFeed(folderPath, forceSearchTitle) {
    const hasFolder = Boolean(folderPath);
    const folderNode = hasFolder ? state.foldersByPath.get(folderPath) : null;

    if (hasFolder && !folderNode) {
      renderSidebar('', false);
      document.title = 'Nie znaleziono folderu — BIEG';
      showStatus('Nie znaleziono takiego folderu.', true);
      return;
    }

    el.statusBox.hidden = true;
    el.viewPost.hidden = true;
    el.viewFeed.hidden = false;

    const queryNorm = stripAccents(state.searchQuery.trim());
    const matches = state.posts.filter((post) => {
      if (hasFolder) {
        const inside = post.folderPath === folderPath || post.folderPath.startsWith(`${folderPath}/`);
        if (!inside) return false;
      }
      if (queryNorm && !post.searchText.includes(queryNorm)) {
        return false;
      }
      return true;
    });

    if (forceSearchTitle) {
      el.feedBreadcrumb.innerHTML = '<a href="#/">Główny feed</a>';
      el.feedTitle.textContent = 'Wyniki wyszukiwania';
      document.title = 'Szukaj — BIEG';
    } else if (hasFolder) {
      renderBreadcrumb(el.feedBreadcrumb, folderPath, false);
      el.feedTitle.textContent = folderNode.name;
      const trailText = getBreadcrumbTrail(folderPath).map((s) => s.name).join(' / ');
      document.title = `${trailText} — BIEG`;
    } else {
      el.feedBreadcrumb.innerHTML = '';
      el.feedTitle.textContent = 'Główny feed';
      document.title = 'BIEG — Bardzo Istotne Elaboraty Gabriela';
    }

    const countLabel = `${matches.length} ${polishPlural(matches.length, 'wpis', 'wpisy', 'wpisów')}`;
    el.feedSubtitle.textContent = state.searchQuery.trim()
      ? `${countLabel} · filtr: „${state.searchQuery.trim()}”`
      : countLabel;

    if (matches.length === 0) {
      const emptyMsg = state.searchQuery.trim()
        ? `Brak wpisów pasujących do „${state.searchQuery.trim()}”.`
        : 'Brak opublikowanych wpisów.';
      el.postList.innerHTML = `<div class="status-box">${escapeHtml(emptyMsg)}</div>`;
    } else {
      el.postList.innerHTML = matches.map((post) => {
        const dateHtml = post.dateLabel
          ? `<time class="post-date" datetime="${escapeHtml(post.dateLabel)}">${escapeHtml(post.dateLabel)}</time>`
          : '';
        const folderHtml = post.folderPath
          ? `<a href="#/folder/${encodePath(post.folderPath)}" class="post-folder-tag">${escapeHtml(post.folderDisplay)}</a>`
          : '';
        const metaHtml = dateHtml || folderHtml
          ? `<div class="post-card-meta">${dateHtml}${folderHtml}</div>`
          : '';
        const excerptHtml = post.excerpt
          ? `<p class="post-card-excerpt">${escapeHtml(post.excerpt)}</p>`
          : '';

        return `
          <article class="post-card">
            ${metaHtml}
            <h2 class="post-card-title">
              <a href="#/tekst/${encodeURIComponent(post.slug)}">${escapeHtml(post.title)}</a>
            </h2>
            ${excerptHtml}
          </article>
        `;
      }).join('');
    }

    renderSidebar(hasFolder ? folderPath : '', !hasFolder && !forceSearchTitle);
  }

  function renderPost(postSlug) {
    const post = state.postsBySlug.get(postSlug);
    if (!post) {
      renderSidebar('', false);
      document.title = 'Nie znaleziono wpisu — BIEG';
      showStatus('Nie znaleziono takiego wpisu.', true);
      return;
    }

    if (post.folderPath) ensureAncestorsExpanded(post.folderPath);
    renderSidebar(post.folderPath, false);

    el.statusBox.hidden = true;
    el.viewFeed.hidden = true;
    el.viewPost.hidden = false;

    if (post.folderPath) {
      renderBreadcrumb(el.postBreadcrumb, post.folderPath, true);
    } else {
      el.postBreadcrumb.innerHTML = '<a href="#/">Główny feed</a>';
    }

    const dateHtml = post.dateLabel
      ? `<time class="post-date" datetime="${escapeHtml(post.dateLabel)}">${escapeHtml(post.dateLabel)}</time>`
      : '';
    const folderHtml = post.folderPath
      ? `<a href="#/folder/${encodePath(post.folderPath)}" class="post-folder-tag">${escapeHtml(post.folderDisplay)}</a>`
      : '';
    el.postMeta.innerHTML = `${dateHtml}${folderHtml}`;
    el.postTitle.textContent = post.title;
    el.postContent.innerHTML = renderMarkdown(post.body);
    el.postBack.href = state.lastFeedHash || '#/';
    document.title = `${post.title} — BIEG`;
  }

  function renderRoute(scrollToTop) {
    if (!state.loaded) {
      showStatus('Ładowanie wpisów…', false);
      return;
    }
    if (state.error) {
      renderSidebar('', false);
      showStatus(state.error, false);
      return;
    }

    const route = parseHash();
    const hasSearch = Boolean(state.searchQuery.trim());

    if (route.type === 'post') {
      if (hasSearch) {
        renderFeed('', true);
      } else {
        renderPost(route.param);
      }
    } else if (route.type === 'folder') {
      state.lastFeedHash = `#/folder/${encodePath(route.param)}`;
      ensureAncestorsExpanded(route.param);
      renderFeed(route.param, false);
    } else {
      state.lastFeedHash = '#/';
      renderFeed('', false);
    }

    if (scrollToTop) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  async function loadPosts() {
    try {
      const response = await fetch(INDEX_URL, { cache: 'no-cache' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const list = await response.json();
      if (!Array.isArray(list)) {
        throw new Error('Nieprawidłowy format index.json');
      }

      const paths = list.map(resolveEntryPath).filter(Boolean);
      const settled = await Promise.allSettled(
        paths.map(async (filePath) => {
          const res = await fetch(encodePath(filePath), { cache: 'no-cache' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          return parseMeta(text, filePath);
        })
      );

      const posts = settled
        .filter((item) => item.status === 'fulfilled')
        .map((item) => item.value);

      posts.sort((a, b) => {
        if (b.dateSort !== a.dateSort) return b.dateSort - a.dateSort;
        return a.title.localeCompare(b.title, 'pl', { sensitivity: 'base' });
      });

      const usedSlugs = new Set();
      const postsBySlug = new Map();
      posts.forEach((post) => {
        let candidate = post.baseSlug;
        let suffix = 2;
        while (usedSlugs.has(candidate)) {
          candidate = `${post.baseSlug}-${suffix}`;
          suffix += 1;
        }
        post.slug = candidate;
        usedSlugs.add(candidate);
        postsBySlug.set(candidate, post);
      });

      const built = buildTree(posts);
      state.posts = posts;
      state.postsBySlug = postsBySlug;
      state.tree = built.root;
      state.foldersByPath = built.foldersByPath;

      if (!state.initializedExpand) {
        state.tree.children.forEach((child) => {
          state.expandedFolders.add(child.path);
        });
        state.initializedExpand = true;
      }

      state.loaded = true;
      state.error = '';
    } catch (err) {
      state.loaded = true;
      state.error = `Nie udało się wczytać ${INDEX_URL}. Sprawdź, czy plik został wygenerowany przez GitHub Actions.`;
    }

    renderRoute(false);
  }

  function updateThemeButton() {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    el.themeToggle.textContent = current === 'dark' ? 'jasny' : 'ciemny';
    el.themeToggle.setAttribute(
      'aria-label',
      current === 'dark' ? 'Przełącz na jasny motyw' : 'Przełącz na ciemny motyw'
    );
  }

  function initTheme() {
    updateThemeButton();
    el.themeToggle.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (e) {}
      updateThemeButton();
    });
  }

  function closeMobileNav() {
    el.sidebar.classList.remove('is-open');
    el.navToggle.setAttribute('aria-expanded', 'false');
  }

  function initNavToggle() {
    el.navToggle.addEventListener('click', () => {
      const open = el.sidebar.classList.toggle('is-open');
      el.navToggle.setAttribute('aria-expanded', String(open));
    });

    el.folderTree.addEventListener('click', (event) => {
      const toggle = event.target.closest('.tree-toggle');
      if (toggle) {
        const folderPath = toggle.getAttribute('data-folder');
        if (state.expandedFolders.has(folderPath)) {
          state.expandedFolders.delete(folderPath);
        } else {
          state.expandedFolders.add(folderPath);
        }
        const route = parseHash();
        const activeFolder = route.type === 'folder'
          ? route.param
          : (route.type === 'post' && state.postsBySlug.get(route.param)
            ? state.postsBySlug.get(route.param).folderPath
            : '');
        renderSidebar(activeFolder, route.type === 'home' && !state.searchQuery.trim());
        return;
      }

      if (event.target.closest('.tree-link')) {
        closeMobileNav();
      }
    });
  }

  function initSearch() {
    el.searchInput.addEventListener('input', () => {
      state.searchQuery = el.searchInput.value;
      renderRoute(false);
    });

    el.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && el.searchInput.value) {
        el.searchInput.value = '';
        state.searchQuery = '';
        renderRoute(false);
      }
    });
  }

  function init() {
    initTheme();
    initNavToggle();
    initSearch();
    window.addEventListener('hashchange', () => renderRoute(true));
    renderRoute(false);
    loadPosts();
  }

  init();
})();
