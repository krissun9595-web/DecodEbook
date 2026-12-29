// The runtime error scrubber does not see hard-coded UI text or static docs.
// Check these during every build without matching SDK imports or model constants.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import ts from 'typescript';
import { aiName } from './product-copy.mjs';

const hits = [];
const misleadingPrivacy = /never indexed|never (?:shared|used to train)|nothing you upload is used to train|the AI reads — it doesn't remember/i;
const files = (dir, pattern) => readdirSync(dir, {recursive: true})
  .filter(name => pattern.test(name)).map(name => join(dir, name));
const sources = ['App.tsx', 'index.tsx', ...files('components', /\.tsx?$/),
  'services/notifications.ts', 'services/welcomeGuide.ts', 'services/chatBilling.ts', 'services/chatRetrieval.ts',
  'services/preparedBookSearch.ts', 'services/bookPreparation.ts', 'services/bookSearchCache.ts', 'services/librarySession.ts'];
sources.push('services/accountBook.ts','services/preparedBookClient.ts','services/searchLimit.ts','utils/bookUploadPause.ts');
const dist=process.argv.includes('--book-staging') ? '.wrangler/book-053-dist' : 'dist';
const pages = files(dist, /\.html$/);
if (!pages.includes(join(dist, 'docs', 'core-vs-ultra.html'))) {
  throw new Error('Missing built Compare page');
}

for (const path of sources) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      const parent = node.parent;
      const isCopy = ts.isJsxText(node) || ts.isJsxAttribute(parent) || ts.isJsxExpression(parent)
        || /\s/.test(node.text) || (ts.isCallExpression(parent) && /^set(Notice|Status|Error|Message)$/.test(parent.expression.getText(source)));
      if (isCopy && (aiName.test(node.text) ||
          (path === join('components','LandingPage.tsx') && misleadingPrivacy.test(node.text)))) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        hits.push(path + ':' + line);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

for (const path of pages) {
  const {document} = parseHTML(readFileSync(path, 'utf8'));
  // Preserve the existing, separately reviewed disclosure in Privacy §3.
  if (path === join(dist, 'privacy.html')) {
    const heading = [...document.querySelectorAll('h2')].find(h => h.textContent === '3. AI & Third-Party Providers');
    if (heading?.nextElementSibling?.localName === 'p') heading.nextElementSibling.remove();
  }
  document.querySelectorAll('style,script:not([type="application/ld+json"])').forEach(node => node.remove());
  const labels = [...document.querySelectorAll('[aria-label],[title],[alt],[placeholder],meta[content]')]
    .flatMap(node => ['aria-label','title','alt','placeholder','content'].map(name => node.getAttribute(name)));
  const structured = [...document.querySelectorAll('script[type="application/ld+json"]')].map(node=>node.textContent);
  const copy = [document.title, document.body.innerText, ...labels, ...structured].join('\n');
  if (aiName.test(copy) || misleadingPrivacy.test(copy)) hits.push(path);
  if (path === join(dist,'faq.html')) {
    const questions = JSON.parse(structured[0]).mainEntity;
    const visible = [...document.querySelectorAll('.q')];
    for (const label of ['Is my book private?', 'How does AI Assistant search my book?',
      'Why is book search paused when I still have credits?',
      'Why are some older chats missing?', 'Can I delete my account and data?']) {
      const answer = visible.filter(node => node.textContent === label);
      const entries = questions.filter(item => item.name === label);
      if (answer.length !== 1 || entries.length !== 1 || !entries[0].acceptedAnswer?.text ||
          answer[0].nextElementSibling?.textContent !== entries[0].acceptedAnswer.text) {
        throw new Error('Visible and structured privacy FAQ must match for ' + label);
      }
    }
  }
}

if (hits.length) throw new Error('Unapproved AI name or privacy claim in product copy:\n' + hits.join('\n'));
console.log('[check-product-copy] passed for ' + sources.length + ' source files and ' + pages.length + ' HTML pages');
