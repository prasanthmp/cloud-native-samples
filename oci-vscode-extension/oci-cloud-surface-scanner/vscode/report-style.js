const fs = require('node:fs');
const path = require('node:path');

const reportStyle = fs.readFileSync(path.join(__dirname, '..', 'report.css'), 'utf8');

function styleSavedReport(html) {
  if (html.includes('<main class="wrap">')) return html;
  const heading = /<body>\s*(<main[^>]*>)?\s*(?:<header[^>]*>)?\s*(<h1>[^<]*<\/h1>)(?:<\/header>)?/;
  const match = html.match(heading);
  if (!match) return html;
  const [, main, title] = match;
  const layout = `<body><header><div class="wrap hero"><div>${title}</div></div></header><main class="wrap">`;
  const viewport = html.includes('name="viewport"') ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">';
  const styled = html.replace(/<style>[\s\S]*?<\/style>/, '')
    .replace('</head>', () => `${viewport}<style>${reportStyle}</style></head>`)
    .replace(heading, () => layout)
    .replaceAll("class='table'", "class='table report-table'")
    .replaceAll('<article>', '<article class="card report-card">');
  return main ? styled : styled.replace('</body>', '</main></body>');
}

module.exports = { reportStyle, styleSavedReport };
