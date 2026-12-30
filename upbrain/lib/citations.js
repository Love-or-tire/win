/**
 * Compact citation formatter for common academic styles.
 * It formats metadata supplied by the caller; it does not verify that a
 * source exists or that the metadata is accurate.
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * @param {string} text
 * @returns {string}
 */
function sentence(text) {
  const value = clean(text);
  if (!value) return '';
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

/**
 * @param {string} family
 * @param {string} given
 */
function initials(given) {
  return clean(given)
    .split(/[\s.-]+/)
    .filter(Boolean)
    .map((part) => `${part[0].toUpperCase()}.`)
    .join(' ');
}

/**
 * Input uses "Family, Given; Family, Given". A bare "Given Family" is also
 * accepted, taking the last word as the family name.
 * @param {string} input
 * @param {boolean} organization
 */
function parseAuthors(input, organization) {
  const raw = clean(input);
  if (!raw) return { list: [], organization: Boolean(organization) };
  if (organization) return { list: [{ literal: raw }], organization: true };

  const list = raw
    .split(/\s*;\s*/)
    .filter(Boolean)
    .map((entry) => {
      const comma = entry.indexOf(',');
      if (comma > 0) {
        return {
          family: entry.slice(0, comma).trim(),
          given: entry.slice(comma + 1).trim(),
        };
      }
      const words = entry.split(/\s+/);
      if (words.length === 1) return { family: words[0], given: '' };
      return {
        family: words[words.length - 1],
        given: words.slice(0, -1).join(' '),
      };
    });
  return { list, organization: false };
}

/**
 * @param {{family?: string, given?: string, literal?: string}} author
 */
function fullName(author) {
  return author.literal || [author.given, author.family].filter(Boolean).join(' ');
}

/**
 * @param {{family?: string, given?: string, literal?: string}} author
 */
function apaName(author) {
  if (author.literal) return author.literal;
  if (!author.given) return author.family;
  return `${author.family}, ${initials(author.given)}`;
}

/**
 * @param {{family?: string, given?: string, literal?: string}} author
 */
function ieeeName(author) {
  if (author.literal) return author.literal;
  return [initials(author.given), author.family].filter(Boolean).join(' ');
}

/**
 * @param {{family?: string, given?: string, literal?: string}} author
 */
function chicagoName(author) {
  if (author.literal) return author.literal;
  return [author.family, author.given].filter(Boolean).join(', ');
}

/**
 * @param {{list: any[], organization: boolean}} authors
 */
function apaAuthors(authors) {
  const names = authors.list.map(apaName);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]}, & ${names[1]}`;
  if (names.length <= 20) return `${names.slice(0, -1).join(', ')}, & ${names.at(-1)}`;
  return `${names.slice(0, 19).join(', ')}, ... ${names.at(-1)}`;
}

/**
 * @param {{list: any[], organization: boolean}} authors
 */
function mlaAuthors(authors) {
  if (authors.organization || authors.list.length === 0) {
    return authors.list.map((author) => author.literal || fullName(author)).join(', ');
  }
  const first = authors.list[0];
  const firstText = first.family && first.given ? `${first.family}, ${first.given}` : fullName(first);
  if (authors.list.length === 1) return firstText;
  if (authors.list.length === 2) return `${firstText}, and ${fullName(authors.list[1])}`;
  return `${firstText}, et al.`;
}

/**
 * @param {{list: any[], organization: boolean}} authors
 */
function chicagoAuthors(authors) {
  const list = authors.list;
  if (list.length === 0) return '';
  if (authors.organization) return list[0].literal;
  if (list.length === 1) return chicagoName(list[0]);
  if (list.length > 10) {
    return `${chicagoName(list[0])}, et al.`;
  }
  const rest = list.slice(1).map(fullName);
  const names = [chicagoName(list[0]), ...rest.slice(0, -1)];
  return `${names.join(', ')}, and ${rest.at(-1)}`;
}

/**
 * @param {{list: any[], organization: boolean}} authors
 * @param {"article"|"book"|"web"} type
 */
function ieeeAuthors(authors, type) {
  const names = authors.list.map(ieeeName);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (type === 'article' && names.length <= 6) {
    return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
  }
  return `${names[0]} et al.`;
}

/**
 * @param {string} pages
 */
function mlaPages(pages) {
  if (!pages) return '';
  const inclusive = /[-–—]/.test(pages);
  return `${inclusive ? 'pp.' : 'p.'} ${pages}`;
}

/**
 * @param {string} text
 */
function shortTitle(text) {
  const value = clean(text);
  return value.length > 44 ? `${value.slice(0, 41)}...` : value;
}

/**
 * Format one reference and a matching in-text citation.
 * @param {Record<string, any>} meta
 */
export function formatCitation(meta = {}) {
  const style = clean(meta.style || 'apa').toLowerCase();
  const type = clean(meta.type || 'article').toLowerCase();
  if (!['apa', 'mla', 'ieee', 'chicago'].includes(style)) {
    throw new Error(`Kiểu trích dẫn không hỗ trợ: ${style}`);
  }
  if (!['article', 'book', 'web'].includes(type)) {
    throw new Error(`Loại nguồn không hỗ trợ: ${type}`);
  }

  const organization = Boolean(meta.organization);
  const authors = parseAuthors(meta.authors, organization);
  const year = clean(meta.year) || 'n.d.';
  const title = clean(meta.title);
  const container = clean(meta.container);
  const publisher = clean(meta.publisher);
  const siteName = clean(meta.siteName);
  const volume = clean(meta.volume);
  const issue = clean(meta.issue);
  const pages = clean(meta.pages);
  const edition = clean(meta.edition);
  const doi = clean(meta.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  const url = clean(meta.url);
  const identifier = doi ? `https://doi.org/${doi}` : url;
  const warnings = [];

  if (authors.list.length === 0) warnings.push('Thiếu tác giả/tổ chức.');
  if (!clean(meta.year)) warnings.push('Thiếu năm; đã dùng "n.d.".');
  if (!title) warnings.push('Thiếu nhan đề.');
  if (type === 'article' && !container) warnings.push('Bài báo thiếu tên tạp chí/hội nghị (container).');
  if (type === 'book' && !publisher) warnings.push('Sách thiếu nhà xuất bản.');
  if (type === 'web' && !url) warnings.push('Nguồn web thiếu URL.');
  if (type === 'web' && !siteName) warnings.push('Nguồn web thiếu tên website/tổ chức.');
  if (organization && authors.list.length > 1) {
    warnings.push('organization=true chỉ dùng một tên tổ chức; bỏ dấu ; trong authors nếu không cần.');
  }

  let citation = '';
  let inText = '';

  if (style === 'apa') {
    const lead = `${apaAuthors(authors)} (${year}).`;
    if (type === 'article') {
      const details = [container, volume ? `${volume}${issue ? `(${issue})` : ''}` : issue ? `(${issue})` : '', pages]
        .filter(Boolean)
        .join(', ');
      citation = [lead, sentence(title), details ? sentence(details) : '', identifier]
        .filter(Boolean)
        .join(' ');
    } else if (type === 'book') {
      const titlePart = edition ? `${title} (${edition})` : title;
      citation = [lead, sentence(titlePart), sentence(publisher), identifier]
        .filter(Boolean)
        .join(' ');
    } else {
      citation = [lead, sentence(title), sentence(siteName), identifier]
        .filter(Boolean)
        .join(' ');
    }
    if (authors.list.length === 0) {
      inText = `("${shortTitle(title)}," ${year})`;
    } else if (authors.organization || authors.list.length === 1) {
      inText = `(${authors.list[0].literal || authors.list[0].family}, ${year})`;
    } else if (authors.list.length === 2) {
      inText = `(${authors.list[0].family} & ${authors.list[1].family}, ${year})`;
    } else {
      inText = `(${authors.list[0].family} et al., ${year})`;
    }
  } else if (style === 'mla') {
    const authorText = sentence(mlaAuthors(authors));
    if (type === 'article') {
      const details = [
        container,
        volume ? `vol. ${volume}` : '',
        issue ? `no. ${issue}` : '',
        year,
        mlaPages(pages),
      ]
        .filter(Boolean)
        .join(', ');
      citation = [authorText, `"${sentence(title)}"`, details ? sentence(details) : '', identifier]
        .filter(Boolean)
        .join(' ')
        .replace(/\.\./g, '.');
    } else if (type === 'book') {
      const details = [edition, publisher, year].filter(Boolean).join(', ');
      citation = [authorText, sentence(title), details ? sentence(details) : '']
        .filter(Boolean)
        .join(' ');
    } else {
      const details = [siteName, year, url].filter(Boolean).join(', ');
      citation = [authorText, `"${sentence(title)}"`, details ? sentence(details) : '']
        .filter(Boolean)
        .join(' ');
    }
    if (authors.list.length === 0) {
      inText = `("${shortTitle(title)}")`;
    } else if (authors.organization || authors.list.length === 1) {
      inText = `(${authors.list[0].literal || authors.list[0].family})`;
    } else if (authors.list.length === 2) {
      inText = `(${authors.list[0].family} and ${authors.list[1].family})`;
    } else {
      inText = `(${authors.list[0].family} et al.)`;
    }
  } else if (style === 'chicago') {
    const authorText = sentence(chicagoAuthors(authors));
    if (type === 'article') {
      const volIssue = [volume, issue ? `no. ${issue}` : ''].filter(Boolean).join(', ');
      const details = [container, volIssue].filter(Boolean).join(' ');
      const pagesPart = pages ? `: ${pages}` : '';
      citation = [
        authorText,
        `${year}.`,
        `"${sentence(title)}"`,
        `${details}${pagesPart}.`,
        identifier ? sentence(identifier) : '',
      ]
        .filter(Boolean)
        .join(' ');
    } else if (type === 'book') {
      const detail = [edition, publisher].filter(Boolean).join('. ');
      citation = [authorText, `${year}.`, sentence(title), sentence(detail), identifier]
        .filter(Boolean)
        .join(' ');
    } else {
      citation = [authorText, `${year}.`, `"${sentence(title)}"`, sentence(siteName), identifier]
        .filter(Boolean)
        .join(' ');
    }
    if (authors.list.length === 0) {
      inText = `("${shortTitle(title)}" ${year})`;
    } else if (authors.organization || authors.list.length === 1) {
      inText = `(${authors.list[0].literal || authors.list[0].family} ${year})`;
    } else if (authors.list.length === 2) {
      inText = `(${authors.list[0].family} and ${authors.list[1].family} ${year})`;
    } else {
      inText = `(${authors.list[0].family} et al. ${year})`;
    }
  } else {
    const authorText = ieeeAuthors(authors, type);
    if (type === 'article') {
      const details = [
        container ? `"${clean(title)}," ${container}` : `"${clean(title)}"`,
        volume ? `vol. ${volume}` : '',
        issue ? `no. ${issue}` : '',
        pages ? `pp. ${pages}` : '',
        year,
      ]
        .filter(Boolean)
        .join(', ');
      citation = `[1] ${[authorText, details].filter(Boolean).join(', ')}${identifier ? `. ${identifier}` : ''}.`;
    } else if (type === 'book') {
      citation = `[1] ${[authorText, clean(title), publisher, year].filter(Boolean).join(', ')}.`;
    } else {
      citation = `[1] ${[authorText, `"${clean(title)}"`, siteName, `[Online]. Available: ${url}`].filter(Boolean).join(', ')}.`;
      if (!url) citation = `[1] ${[authorText, `"${clean(title)}"`, siteName, year].filter(Boolean).join(', ')}.`;
    }
    inText = '[1]';
  }

  return {
    style,
    type,
    citation: citation.replace(/\s+/g, ' ').replace(/\s\./g, '.').trim(),
    in_text: inText,
    warnings: [...new Set(warnings)],
    note: 'Định dạng dựa trên metadata bạn cung cấp; hãy kiểm tra lại tên tác giả, năm, trang và DOI/URL trước khi nộp.',
  };
}
