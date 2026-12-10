const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_SIDE = 1280;
const MAX_ITEMS = 50;
const STORAGE_KEY = 'fridge.ingredients';
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const FILE_ERROR = 'JPG, PNG, WebP 10MB 이하만 올릴 수 있어요.';

const $ = (id) => document.getElementById(id);

let items = load(); // [{ name, manual }]
let imageData = null; // 리사이즈한 data URL
let requestId = 0; // 사진을 바꾸면 이전 응답은 버린다
let pending = null; // 진행 중인 인식 요청의 AbortController
let finishEdit = null; // 편집 중인 칩을 확정하는 함수

function load() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    return Array.isArray(saved) ? saved.filter((i) => typeof i?.name === 'string') : [];
  } catch {
    return [];
  }
}

function save() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // 저장소를 쓸 수 없어도 화면은 동작한다
  }
}

function showError(message) {
  $('error').textContent = message;
  $('error').hidden = !message;
}

function showNotice(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function setLoading(loading) {
  $('loading').hidden = !loading;
  $('recognize').disabled = loading || !imageData;
}

// 중복·빈 값·개수 제한 확인. 문제가 있으면 안내 문구를 돌려준다.
function checkName(name, ignoreIndex = -1) {
  if (!name) return '재료 이름을 입력해 주세요.';
  const key = name.toLowerCase();
  if (items.some((item, i) => i !== ignoreIndex && item.name.toLowerCase() === key)) {
    return `'${name}'은(는) 이미 있어요.`;
  }
  if (ignoreIndex === -1 && items.length >= MAX_ITEMS) return `재료는 최대 ${MAX_ITEMS}개까지예요.`;
  return '';
}

function chipButton(text, label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  // 편집 중에 눌러도 blur 로 칩 위치가 밀려 클릭이 사라지지 않게 한다
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', () => {
    finishEdit?.(true);
    onClick();
  });
  return button;
}

function fillChip(li, item) {
  const name = chipButton(item.name, `${item.name} 수정`, () => startEdit(li, item));
  name.title = '눌러서 수정';
  const remove = chipButton('×', `${item.name} 삭제`, () => {
    items.splice(items.indexOf(item), 1);
    showNotice('');
    commit();
    $('add-input').focus();
  });
  li.replaceChildren(name, remove);
}

function render() {
  const chips = items.map((item) => {
    const li = document.createElement('li');
    fillChip(li, item);
    return li;
  });
  $('chips').replaceChildren(...chips);
  $('empty').hidden = items.length > 0;
  $('count').textContent = items.length ? `${items.length}개` : '';
  $('next').disabled = items.length === 0;
}

function commit() {
  save();
  render();
}

function startEdit(li, item) {
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 30;
  input.value = item.name;
  input.setAttribute('aria-label', '재료 이름 수정');
  let done = false;

  const finish = (apply) => {
    if (done) return;
    done = true;
    finishEdit = null;
    const value = input.value.trim();
    if (apply && value !== item.name) {
      const problem = checkName(value, items.indexOf(item));
      if (problem) {
        showNotice(problem);
      } else {
        item.name = value;
        item.manual = true;
        showNotice('');
      }
    }
    save();
    // 다른 칩의 버튼이 사라지지 않도록 이 칩만 다시 그린다
    fillChip(li, item);
  };
  finishEdit = finish;

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return; // 한글 조합 중 Enter 무시
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    finish(event.key === 'Enter');
    li.querySelector('button').focus();
  });
  input.addEventListener('blur', () => finish(true));
  li.replaceChildren(input);
  input.focus();
  input.select();
}

async function resizeImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; // 투명 PNG 대비
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

async function selectFile(file) {
  if (!file) return;
  if (!ALLOWED_TYPES.includes(file.type) || file.size > MAX_FILE_BYTES) {
    showError(FILE_ERROR);
    return;
  }
  const id = ++requestId;
  pending?.abort();
  imageData = null;
  setLoading(false);
  showError('');
  showNotice('');
  try {
    const data = await resizeImage(file);
    if (id !== requestId) return;
    imageData = data;
  } catch {
    if (id !== requestId) return;
    $('preview').hidden = true;
    $('drop-hint').hidden = false;
    showError('사진을 열 수 없어요. 다른 파일을 선택해 주세요.');
    return;
  }
  $('preview').src = imageData;
  $('preview').hidden = false;
  $('drop-hint').hidden = true;
  $('pick').textContent = '다시 선택';
  setLoading(false);
}

async function recognize() {
  if (!imageData) return;
  const id = ++requestId;
  pending?.abort();
  pending = new AbortController();
  showError('');
  showNotice('');
  setLoading(true);
  try {
    const response = await fetch('/api/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: imageData }),
      signal: AbortSignal.any([pending.signal, AbortSignal.timeout(70_000)]),
    });
    const data = await response.json();
    if (id !== requestId) return;
    if (!response.ok) {
      showError(data.message);
      return;
    }
    // 빈 결과로는 기존 목록을 지우지 않는다
    if (data.ingredients.length === 0) {
      showNotice('재료를 찾지 못했어요. 직접 추가해 주세요.');
      return;
    }
    finishEdit?.(true); // 편집 중인 값을 먼저 확정해야 목록 교체 때 보존된다
    // 직접 추가·수정한 재료는 남기고 이전 인식 결과만 교체한다
    items = items.filter((item) => item.manual);
    for (const name of data.ingredients) {
      if (!checkName(name)) items.push({ name, manual: false });
    }
    commit();
  } catch {
    if (id === requestId) showError('연결이 원활하지 않아요. 다시 시도해 주세요.');
  } finally {
    if (id === requestId) setLoading(false);
  }
}

$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (event) => {
  selectFile(event.target.files[0]);
  event.target.value = ''; // 같은 파일도 다시 선택 가능
});
$('recognize').addEventListener('click', recognize);

// 영역 밖에 놓았을 때 브라우저가 파일을 여는 것을 막는다
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());
const dropzone = $('dropzone');
dropzone.addEventListener('dragover', () => dropzone.classList.add('dragover'));
dropzone.addEventListener('dragleave', (event) => {
  if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('dragover');
});
dropzone.addEventListener('drop', (event) => {
  dropzone.classList.remove('dragover');
  selectFile(event.dataTransfer.files[0]);
});

$('add-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.isComposing) event.preventDefault();
});
$('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = $('add-input').value.trim();
  const problem = checkName(name);
  showNotice(problem);
  if (problem) return;
  items.push({ name, manual: true });
  $('add-input').value = '';
  commit();
});

$('next').addEventListener('click', () => {
  save();
  showNotice('재료 목록을 저장했어요. 레시피 추천은 2단계에서 연결됩니다.');
});

render();
