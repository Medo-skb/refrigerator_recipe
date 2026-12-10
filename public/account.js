// 3단계: 로그인, 프로필, 레시피 저장. app.js 와 recipes.js 의 함수를 함께 사용한다.
// 접근 제어는 Supabase 의 행 수준 보안(RLS)이 담당한다.
(async () => {
  const PENDING_KEY = 'fridge.pendingSave';
  const PENDING_TTL_MS = 60 * 60 * 1000;
  const NETWORK_ERROR = '연결이 원활하지 않아요. 다시 시도해 주세요.';

  let config = {};
  try {
    config = await (await fetch('/api/config')).json();
  } catch {
    // 설정을 못 읽으면 1·2단계만 동작한다
  }
  if (!config.supabaseUrl || !window.supabase) return;

  // PKCE: 메일 링크가 해시 대신 ?code= 로 돌아와 화면 이동(#)과 겹치지 않는다
  const db = window.supabase.createClient(config.supabaseUrl, config.publishableKey, {
    auth: { flowType: 'pkce' },
  });

  let user = null;
  let profile = null;
  let saved = new Map(); // recipe_hash -> id
  let book = [];

  function dbMessage(error) {
    if (error.code === '23505') return '이미 저장된 레시피예요.';
    if (error.code === 'PGRST301' || /jwt/i.test(error.message)) return '로그인이 만료됐어요. 다시 로그인해 주세요.';
    console.error(error.code, error.message);
    return '처리하지 못했어요. 다시 시도해 주세요.';
  }

  async function hashRecipe(recipe) {
    const key = JSON.stringify([recipe.title, recipe.ingredients.map((i) => i.name), recipe.steps]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function readPending() {
    try {
      const pending = JSON.parse(localStorage.getItem(PENDING_KEY));
      return pending && Date.now() - pending.at < PENDING_TTL_MS ? pending : null;
    } catch {
      return null;
    }
  }

  function setPending(value) {
    try {
      if (value) localStorage.setItem(PENDING_KEY, JSON.stringify({ ...value, at: Date.now() }));
      else localStorage.removeItem(PENDING_KEY);
    } catch {
      // 저장소를 쓸 수 없으면 로그인 후 다시 눌러야 한다
    }
  }

  async function saveRecipe(recipe, source) {
    const hash = await hashRecipe(recipe);
    if (saved.has(hash)) return null;
    const { data, error } = await db
      .from('saved_recipes')
      .insert({
        user_id: user.id,
        title: recipe.title,
        recipe_json: recipe,
        source_ingredients: source,
        recipe_hash: hash,
      })
      .select('id')
      .single();
    if (error) return error;
    saved.set(hash, data.id);
    return null;
  }

  // 레시피 카드의 저장/해제 버튼
  window.addSaveButton = (card, recipe) => {
    const button = element('button', '♡ 저장', 'secondary');
    button.type = 'button';
    const message = element('p', '', 'error');
    message.hidden = true;
    const source = (() => {
      try {
        return JSON.parse(result.source);
      } catch {
        return [];
      }
    })();
    let hash = '';
    const paint = () => {
      const on = saved.has(hash);
      button.textContent = on ? '♥ 저장됨' : '♡ 저장';
      button.setAttribute('aria-pressed', String(on));
    };
    hashRecipe(recipe).then((value) => {
      hash = value;
      paint();
    });

    button.addEventListener('click', async () => {
      if (!user) {
        setPending({ recipe, source });
        location.hash = '#login';
        return;
      }
      button.disabled = true;
      message.hidden = true;
      try {
        let error = null;
        if (saved.has(hash)) {
          ({ error } = await db.from('saved_recipes').delete().eq('id', saved.get(hash)));
          if (!error) saved.delete(hash);
        } else {
          error = await saveRecipe(recipe, source);
        }
        if (error) {
          message.textContent = dbMessage(error);
          message.hidden = false;
        }
      } catch {
        message.textContent = NETWORK_ERROR;
        message.hidden = false;
      }
      button.disabled = false;
      paint();
    });
    card.append(button, message);
  };

  // ---------- 내 레시피북 ----------
  function bookCard(row) {
    const card = recipeCard(row.recipe_json, { savable: false });
    const actions = element('div', '', 'actions');
    const favorite = element('button', row.is_favorite ? '★ 즐겨찾기' : '☆ 즐겨찾기', 'secondary');
    const again = element('button', '이 재료로 다시 추천', 'secondary');
    const remove = element('button', '삭제', 'text-button danger');
    const memo = element('textarea');
    memo.maxLength = 2000;
    memo.value = row.memo ?? '';
    memo.placeholder = '나만의 메모';
    memo.setAttribute('aria-label', `${row.title} 메모`);
    const saveMemo = element('button', '메모 저장', 'secondary');
    for (const button of [favorite, again, remove, saveMemo]) button.type = 'button';

    const update = async (values, done) => {
      const { error } = await db.from('saved_recipes').update(values).eq('id', row.id);
      if (error) return setText('book-message', dbMessage(error));
      Object.assign(row, values);
      done();
    };
    favorite.addEventListener('click', () =>
      update({ is_favorite: !row.is_favorite }, () => {
        favorite.textContent = row.is_favorite ? '★ 즐겨찾기' : '☆ 즐겨찾기';
        setText('book-message', '');
      }),
    );
    saveMemo.addEventListener('click', () =>
      update({ memo: memo.value }, () => setText('book-message', '메모를 저장했어요.')),
    );
    again.addEventListener('click', () => {
      const names = row.source_ingredients.length
        ? row.source_ingredients
        : row.recipe_json.ingredients.filter((i) => i.have).map((i) => i.name);
      if (!window.confirm('현재 재료 목록을 이 레시피의 재료로 바꿀까요?')) return;
      items = names.map((name) => ({ name, manual: true }));
      commit();
      location.hash = '#recipes';
    });
    remove.addEventListener('click', async () => {
      if (!window.confirm(`'${row.title}' 레시피를 삭제할까요?`)) return;
      const { error } = await db.from('saved_recipes').delete().eq('id', row.id);
      if (error) return setText('book-message', dbMessage(error));
      saved.delete(row.recipe_hash);
      book = book.filter((r) => r !== row);
      renderBook();
    });

    actions.append(favorite, again, remove);
    card.append(memo, saveMemo, actions);
    return card;
  }

  function renderBook() {
    const query = $('search').value.trim().toLowerCase();
    const rows = book.filter((row) => {
      if ($('favorites-only').checked && !row.is_favorite) return false;
      const text = [row.title, ...row.recipe_json.ingredients.map((i) => i.name)].join(' ').toLowerCase();
      return text.includes(query);
    });
    if ($('sort').value === 'time') {
      const time = (row) => row.recipe_json.cookTimeMinutes ?? Infinity;
      rows.sort((a, b) => time(a) - time(b));
    }
    $('book').replaceChildren(...rows.map(bookCard));
    setText('book-message', rows.length ? '' : book.length ? '조건에 맞는 레시피가 없어요.' : '아직 저장한 레시피가 없어요.');
  }

  async function loadBook() {
    setText('book-message', '불러오는 중이에요.');
    $('book').replaceChildren();
    const { data, error } = await db
      .from('saved_recipes')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) return setText('book-message', dbMessage(error));
    book = data;
    saved = new Map(data.map((row) => [row.recipe_hash, row.id]));
    renderBook();
  }

  // ---------- 프로필 ----------
  function fillProfile() {
    $('nickname').textContent = profile?.nickname || user?.email || '';
    $('profile-nickname').value = profile?.nickname ?? '';
    $('profile-servings').value = profile?.default_servings ?? 2;
    const diets = profile?.diet_restrictions ?? [];
    const avoid = (profile?.avoid_ingredients ?? []).join(', ');
    for (const box of document.querySelectorAll('input[name="profile-diet"]')) box.checked = diets.includes(box.value);
    $('profile-avoid').value = avoid;
    // 2단계 추천 조건의 기본값
    $('servings').value = String(profile?.default_servings ?? 2);
    for (const box of document.querySelectorAll('input[name="diet"]')) box.checked = diets.includes(box.value);
    $('avoid').value = avoid;
  }

  $('profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = {
      user_id: user.id,
      nickname: $('profile-nickname').value.trim() || null,
      default_servings: Number($('profile-servings').value),
      diet_restrictions: [...document.querySelectorAll('input[name="profile-diet"]:checked')].map((c) => c.value),
      avoid_ingredients: $('profile-avoid').value.split(',').map((v) => v.trim()).filter(Boolean),
    };
    const { error } = await db.from('profiles').upsert(values);
    if (error) return setText('profile-message', dbMessage(error));
    profile = values;
    fillProfile();
    setText('profile-message', '저장했어요.');
  });

  $('delete-account').addEventListener('click', async () => {
    if (!window.confirm('계정과 저장한 레시피가 모두 삭제되고 되돌릴 수 없어요. 삭제할까요?')) return;
    try {
      const { data } = await db.auth.getSession();
      const response = await fetch('/api/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${data.session?.access_token}` },
      });
      if (!response.ok) return setText('profile-message', (await response.json()).message);
      await db.auth.signOut({ scope: 'local' });
      location.hash = '';
    } catch {
      setText('profile-message', NETWORK_ERROR);
    }
  });

  // ---------- 로그인 ----------
  const credentials = () => ({ email: $('email').value.trim(), password: $('password').value });

  function loginMessage(error, notice = '') {
    setText('login-error', error);
    setText('login-notice', notice);
  }

  function authMessage(error) {
    if (error.code === 'email_not_confirmed') {
      $('resend').hidden = false;
      return '메일함에서 확인 링크를 눌러 주세요.';
    }
    if (error.status === 429) return '요청이 많아요. 잠시 후 다시 시도해 주세요.';
    if (error.code === 'weak_password') return '더 복잡한 비밀번호를 사용해 주세요.';
    // 계정이 있는지 알 수 없도록 같은 문구를 쓴다
    return '이메일 또는 비밀번호를 확인해 주세요.';
  }

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    loginMessage('');
    const { error } = await db.auth.signInWithPassword(credentials());
    if (error) loginMessage(authMessage(error));
  });

  $('signup').addEventListener('click', async () => {
    if (!$('login-form').reportValidity()) return;
    loginMessage('');
    const { error } = await db.auth.signUp({ ...credentials(), options: { emailRedirectTo: location.origin } });
    if (error) return loginMessage(authMessage(error));
    $('resend').hidden = false;
    loginMessage('', '확인 메일을 보냈어요. 같은 브라우저에서 메일의 링크를 눌러 주세요.');
  });

  $('resend').addEventListener('click', async () => {
    if (!$('email').reportValidity()) return;
    const { error } = await db.auth.resend({
      type: 'signup',
      email: credentials().email,
      options: { emailRedirectTo: location.origin },
    });
    loginMessage(error ? authMessage(error) : '', error ? '' : '확인 메일을 다시 보냈어요.');
  });

  $('forgot').addEventListener('click', async () => {
    if (!$('email').reportValidity()) return;
    const { error } = await db.auth.resetPasswordForEmail(credentials().email, { redirectTo: location.origin });
    loginMessage(
      error ? authMessage(error) : '',
      error ? '' : '가입된 주소라면 재설정 메일을 보냈어요. 같은 브라우저에서 링크를 눌러 주세요.',
    );
  });

  $('reset-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const { error } = await db.auth.updateUser({ password: $('new-password').value });
    if (error) return setText('reset-message', '비밀번호를 바꾸지 못했어요. 더 복잡한 비밀번호로 다시 시도해 주세요.');
    $('new-password').value = '';
    setText('reset-message', '비밀번호를 바꿨어요.');
  });

  $('logout').addEventListener('click', async () => {
    setPending(null);
    await db.auth.signOut();
    location.hash = '';
  });

  for (const id of ['search', 'sort', 'favorites-only']) $(id).addEventListener('input', renderBook);

  // ---------- 상태 반영 ----------
  window.onViewShown = (view) => {
    if (['book', 'profile'].includes(view) && !user) {
      location.hash = '#login';
    } else if (view === 'book') {
      loadBook();
    } else if (view === 'profile') {
      setText('profile-message', '');
      fillProfile();
    }
  };

  async function applyUser(next) {
    user = next;
    $('login-link').hidden = Boolean(user);
    $('user-menu').hidden = !user;
    profile = null;
    saved = new Map();
    book = [];
    if (user) {
      const [profileResult, savedResult] = await Promise.all([
        db.from('profiles').select('*').eq('user_id', user.id).maybeSingle(),
        db.from('saved_recipes').select('id, recipe_hash'),
      ]);
      profile = profileResult.data;
      saved = new Map((savedResult.data ?? []).map((row) => [row.recipe_hash, row.id]));
      fillProfile();

      // 로그인 전에 누른 저장을 이어서 처리한다
      const pending = readPending();
      setPending(null);
      if (pending) {
        const error = await saveRecipe(pending.recipe, pending.source);
        if (error) window.alert(dbMessage(error));
        location.hash = '#book';
      } else if (location.hash === '#login') {
        location.hash = items.length ? '#recipes' : '';
      }
    } else {
      $('password').value = '';
    }
    renderRecipes();
    showView();
  }

  let loadedFor; // 같은 사용자의 토큰 갱신은 다시 불러오지 않는다
  db.auth.onAuthStateChange((event, session) => {
    // 콜백 안에서 바로 Supabase 를 호출하지 않는다
    setTimeout(async () => {
      const next = session?.user ?? null;
      if (event === 'PASSWORD_RECOVERY') location.hash = '#reset';
      if (loadedFor === (next?.id ?? null)) return;
      loadedFor = next?.id ?? null;
      await applyUser(next);
    }, 0);
  });

  $('account-nav').hidden = false;
})();
