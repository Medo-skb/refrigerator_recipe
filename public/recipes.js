// 2단계: 레시피 추천 화면. app.js 의 $, items, finishEdit, save 를 함께 사용한다.
const RECIPE_KEY = 'fridge.recipes';
const MAX_EXCLUDE = 20;

let result = loadResult(); // { source, recipes, shown }
let recipeRequest = null; // 진행 중인 요청의 AbortController

function loadResult() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(RECIPE_KEY));
    if (Array.isArray(saved?.recipes) && Array.isArray(saved?.shown)) return saved;
  } catch {
    // 저장소를 쓸 수 없으면 빈 상태로 시작
  }
  return { source: '', recipes: [], shown: [] };
}

function saveResult() {
  try {
    sessionStorage.setItem(RECIPE_KEY, JSON.stringify(result));
  } catch {
    // 저장소를 쓸 수 없어도 화면은 동작한다
  }
}

// 재료 목록이 바뀌었는지 비교하기 위한 값
function ingredientKey() {
  return JSON.stringify(items.map((item) => item.name).sort());
}

function setText(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function recipeCard(recipe, { savable = true } = {}) {
  const card = element('details', '', 'card recipe');
  const summary = element('summary');
  const have = recipe.ingredients.filter((i) => i.have).length;
  const meta = [
    recipe.cookTimeMinutes ? `⏱ ${recipe.cookTimeMinutes}분` : '',
    `난이도 ${recipe.difficulty}`,
    `보유 재료 ${have}/${recipe.ingredients.length}`,
  ];
  summary.append(
    element('h3', recipe.title),
    element('p', recipe.summary),
    element('p', meta.filter(Boolean).join(' · '), 'muted'),
  );

  const list = element('ul', '', 'recipe-ingredients');
  for (const item of recipe.ingredients) {
    const line = [item.name, item.amount].filter(Boolean).join(' ');
    const li = element('li', `${item.have ? '✔' : '✖'} ${line}${item.have ? '' : ' (부족)'}`);
    if (!item.have) li.className = 'missing';
    list.append(li);
  }
  const steps = element('ol');
  steps.append(...recipe.steps.map((step) => element('li', step)));

  card.append(summary, element('h4', `재료 (${recipe.servings}인분)`), list, element('h4', '조리 순서'), steps);
  if (recipe.tips) card.append(element('p', `💡 ${recipe.tips}`, 'notice'));
  // 3단계(account.js)가 준비된 경우에만 저장 버튼을 붙인다
  if (savable) window.addSaveButton?.(card, recipe);
  return card;
}

function renderRecipes() {
  $('recipes').replaceChildren(...result.recipes.map((recipe) => recipeCard(recipe)));
  $('recipe-empty').hidden = result.recipes.length > 0 || recipeRequest !== null;
  $('suggest').textContent = result.recipes.length ? '다시 추천' : '추천받기';
  $('suggest').disabled = recipeRequest !== null;
  $('recipe-loading').hidden = recipeRequest === null;
}

const VIEWS = ['ingredients', 'recipes', 'login', 'reset', 'book', 'profile'];
const VIEW_STEPS = { ingredients: 'step-1', recipes: 'step-2', book: 'step-3' };

function currentView() {
  const name = location.hash.slice(1);
  if (name === 'recipes') return items.length ? 'recipes' : 'ingredients';
  return VIEWS.includes(name) ? name : 'ingredients';
}

function showView() {
  const view = currentView();
  for (const name of VIEWS) $(`view-${name}`).hidden = name !== view;
  for (const [name, step] of Object.entries(VIEW_STEPS)) {
    if (name === view) $(step).setAttribute('aria-current', 'step');
    else $(step).removeAttribute('aria-current');
  }
  window.onViewShown?.(view);
  if (view !== 'recipes') return;

  $('summary').replaceChildren(...items.map((item) => element('li', item.name)));
  const changed = result.recipes.length && result.source !== ingredientKey();
  setText('recipe-notice', changed ? '재료가 바뀌었어요. "다시 추천"을 눌러 주세요.' : '');
  renderRecipes();
  window.scrollTo(0, 0);
}

async function suggest() {
  if (recipeRequest || !items.length) return;
  const controller = new AbortController();
  recipeRequest = controller;
  const source = ingredientKey();
  // 같은 재료로 다시 요청하면 이미 본 요리는 제외한다
  const shown = result.source === source ? result.shown : [];
  setText('recipe-error', '');
  setText('recipe-notice', '');
  renderRecipes();

  try {
    const response = await fetch('/api/recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ingredients: items.map((item) => item.name),
        options: {
          servings: Number($('servings').value),
          maxTimeMinutes: Number($('max-time').value) || null,
          style: $('style').value || null,
          diets: [...document.querySelectorAll('input[name="diet"]:checked')].map((c) => c.value),
          avoid: $('avoid').value.split(',').map((v) => v.trim()).filter(Boolean),
          excludeTitles: shown,
        },
      }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]),
    });
    const data = await response.json();
    if (controller.signal.aborted) return;
    if (!response.ok) {
      setText('recipe-error', data.message);
    } else if (!data.recipes.length) {
      setText('recipe-notice', '레시피를 만들지 못했어요. 다시 시도하거나 조건을 완화해 보세요.');
    } else {
      const titles = data.recipes.map((r) => r.title);
      result = { source, recipes: data.recipes, shown: [...shown, ...titles].slice(-MAX_EXCLUDE) };
      saveResult();
    }
  } catch {
    if (!controller.signal.aborted) setText('recipe-error', '연결이 원활하지 않아요. 다시 시도해 주세요.');
  } finally {
    if (recipeRequest === controller) {
      recipeRequest = null;
      renderRecipes();
    }
  }
}

function cancelSuggest() {
  recipeRequest?.abort();
  recipeRequest = null;
  renderRecipes();
}

$('options').addEventListener('submit', (event) => {
  event.preventDefault();
  suggest();
});
$('cancel').addEventListener('click', cancelSuggest);
$('next').addEventListener('click', () => {
  finishEdit?.(true);
  save();
  location.hash = '#recipes';
});
window.addEventListener('hashchange', () => {
  // 재료 화면으로 돌아가면 진행 중인 요청은 취소한다
  if (location.hash !== '#recipes') cancelSuggest();
  showView();
});

showView();
