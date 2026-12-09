/**
 * Home: what it offers and what it deliberately does not. Sending happens in
 * chat, not on the web, so Home has no Send; there is no Settings entry and
 * no followers count. The balance starts covered.
 *
 * The page is a client component that needs a browser to render, so this
 * reads its source, the same way test/exploreTasksUi does.
 *
 * Run: node --test test/homeUi.test.js
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HOME = fs.readFileSync(path.join(__dirname, '..', 'web', 'app', 'dashboard', 'page.tsx'), 'utf8');

describe('Home leaves out what the web does not do', () => {
  it('has no Send, no Settings and no Followers', () => {
    assert.doesNotMatch(HOME, /label="Send"/);
    assert.doesNotMatch(HOME, /Settings/);
    assert.doesNotMatch(HOME, /Followers/i);
  });

  it('offers Receive, Swap, Create task and Profile as quick actions', () => {
    // Labels are translation keys (web/lib/i18n/home.ts): Receive, Swap, Create task, Profile.
    for (const [href, label] of [
      ['/dashboard/wallet?s=fund', "t('home.actions.receive')"],
      ['/dashboard/swap', "t('nav.swap')"],
      ['/dashboard/explore/new', "t('home.actions.createTask')"],
      ['/dashboard/account?s=profile', "t('home.actions.profile')"],
    ]) {
      assert.ok(HOME.includes(`href="${href}"`) && HOME.includes(`label={${label}}`), `${label} is missing`);
    }
  });
});

describe('fitting a phone', () => {
  it('lets the overview cards shrink, so a long subtitle is cut short rather than widening the page', () => {
    // Without min-w-0 on its items, the grid track grows to the full one-line
    // subtitle: in Indonesian that put the cards 12px past a 360px screen.
    assert.match(HOME, /\{slide === 'overview' \? \(\s*<div className="!mt-\[13\.5px\] grid min-w-0 gap-\[11\.5px\] \[&>\*\]:min-w-0">/);
  });
});

describe('figures', () => {
  it('starts the balance covered and never shows a dollar amount', () => {
    assert.match(HOME, /const \[balanceOpen, setBalanceOpen\] = useState\(false\);/);
    assert.doesNotMatch(HOME, /\$\d|USD/);
  });

  it('reads task counts from the session-scoped route, and shows dashes until they load', () => {
    assert.match(HOME, /fetch\('\/api\/tasks\/mine'\)/);
    assert.match(HOME, /\{taskCounts \? taskCounts\[key\] : '-'\}/);
  });

  it('does not show invite credit on Home, where it could read as money', () => {
    // The Invites tile made way for Trending tokens; the count lives on Account.
    assert.doesNotMatch(HOME, /invite\?\.credits/);
    assert.match(HOME, /<TrendingTokens \/>/);
  });
});

describe('dropdown cards', () => {
  it('starts Your tasks and Quick actions closed, each opened by its header', () => {
    assert.match(HOME, /const \[tasksOpen, setTasksOpen\] = useState\(false\);/);
    assert.match(HOME, /const \[actionsOpen, setActionsOpen\] = useState\(false\);/);
    assert.match(HOME, /title=\{t\('home\.tasks\.title'\)\}[\s\S]{0,120}open=\{tasksOpen\}\s+onToggle=\{\(\) => setTasksOpen\(\(open\) => !open\)\}/);
    assert.match(HOME, /title=\{t\('home\.actions\.title'\)\}[\s\S]{0,120}open=\{actionsOpen\}\s+onToggle=\{\(\) => setActionsOpen\(\(open\) => !open\)\}/);
    const card = fs.readFileSync(path.join(__dirname, '..', 'web', 'components', 'AppCard.tsx'), 'utf8');
    assert.match(card, /aria-expanded=\{open\}/);
    assert.match(card, /\{open \? <div id=\{id\}>\{children\}<\/div> : null\}/);
  });
});
