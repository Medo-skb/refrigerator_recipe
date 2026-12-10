# PRD Step 3 — 사용자 프로필 및 레시피 저장 (Supabase)

## 1. 개요
사용자가 프로필(계정)을 만들고, 마음에 드는 레시피를 저장·조회·관리할 수 있게 한다. 이로써 일회성 도구가 "나만의 레시피북"으로 확장된다.

- 선행 조건: Step 1(재료 인식), Step 2(레시피 생성) 완료
- AI 모델 변경 없음 (저장·조회 기능은 모델 호출 불필요)
- **인증: Supabase Auth / 데이터베이스: Supabase Postgres** (확정)
- Supabase 프로젝트: `Vibe Coding` (ref `iiedgunmncuqmipdmqbw`, 리전 `ap-northeast-1`, Postgres 17)

## 2. 목표 / 비목표
**목표**
- Supabase Auth 회원가입/로그인으로 사용자 프로필을 만든다.
- Step 2 결과의 레시피를 Supabase에 저장하고, 내 레시피 목록에서 조회·검색·삭제한다.
- 프로필에 식단 선호를 저장해 Step 2 옵션 기본값으로 사용한다.

**비목표**
- 레시피 공유/소셜 기능, 댓글
- 결제·구독
- 소셜 로그인(후속 확장 후보)

## 3. 사용자 시나리오
1. 첫 방문 → 레시피 추천까지 비로그인으로 사용 가능
2. "저장" 클릭 시 비로그인이면 로그인/가입 유도(진행 중이던 레시피는 유지)
3. 가입 시 확인 메일의 링크를 눌러 인증 → 로그인
4. 레시피 저장 → "내 레시피북"에서 확인
5. 프로필에서 식단 제한·기피 재료 설정 → 다음 추천 때 자동 반영
6. 저장한 레시피 상세 보기, 메모 작성, 삭제

## 4. 화면 구성
| 화면 | 내용 |
|---|---|
| 로그인/가입 | 이메일 + 비밀번호, "확인 메일을 보냈어요" 안내, 오류 메시지, 비밀번호 재설정 링크 |
| 비밀번호 재설정 | 재설정 메일 링크로 진입해 새 비밀번호 설정 |
| 헤더 프로필 메뉴 | 닉네임, 내 레시피북, 프로필 설정, 로그아웃 |
| 프로필 설정 | 닉네임, 기본 인원수, 식단 제한, 기피 재료/알레르기, 계정 삭제 |
| 레시피 카드(Step 2 확장) | "♡ 저장" 토글 버튼 |
| 내 레시피북 | 저장 레시피 카드 그리드, 검색(제목·재료), 정렬(최신순/조리시간), 즐겨찾기 필터 |
| 저장 레시피 상세 | Step 2 상세와 동일 + 개인 메모 편집, 삭제, "이 재료로 다시 추천" |

## 5. 기능 요구사항
### 5.1 인증/프로필
- FR-1: Supabase Auth의 이메일+비밀번호 방식으로 가입·로그인·로그아웃·비밀번호 재설정(`signUp`, `signInWithPassword`, `signOut`, `resetPasswordForEmail`, `updateUser`). 이메일 확인은 켜 둔다.
- FR-2: 프로필 필드: 닉네임, 기본 인원수, 식단 제한[], 기피 재료/알레르기[]. 가입 시 DB 트리거로 `profiles` 행을 자동 생성한다.
- FR-3: 프로필 값은 Step 2 옵션 패널의 기본값으로 자동 채워진다(사용자가 매번 변경 가능).
- FR-4: 계정 삭제는 확인 절차 후 서버 `DELETE /api/account`에서 처리한다. 서버는 요청자의 액세스 토큰을 검증하고 **토큰에서 얻은 사용자 ID만** 삭제한다. 프로필·저장 레시피는 FK `on delete cascade`로 함께 삭제된다.

### 5.2 레시피 저장
- FR-5: 레시피 카드/상세에서 저장·저장 해제 토글. 중복 저장 방지(동일 사용자 + 동일 레시피 해시).
- FR-6: 저장 데이터는 Step 2 JSON 스키마 전체 + 저장 시점의 원본 재료 목록 + 메모 + 즐겨찾기 여부 + 생성/수정 시각.
- FR-7: 내 레시피북에서 목록·검색·정렬·삭제, 메모 수정.
- FR-8: 비로그인 상태에서 저장 시도 시 로그인 후 자동으로 저장을 이어서 수행한다(이메일 확인을 거쳐도 유지되도록 `localStorage`에 임시 보관).

## 6. 데이터 모델
`auth.users`는 Supabase Auth가 관리하며, 앱 테이블은 `public` 스키마에 만든다.

```sql
create table public.profiles (
  user_id           uuid primary key references auth.users (id) on delete cascade,
  nickname          text check (char_length(nickname) <= 30),
  default_servings  smallint not null default 2 check (default_servings between 1 and 6),
  diet_restrictions text[] not null default '{}',
  avoid_ingredients text[] not null default '{}',
  updated_at        timestamptz not null default now()
);

create table public.saved_recipes (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title              text not null,
  recipe_json        jsonb not null,
  source_ingredients text[] not null default '{}',
  memo               text check (char_length(memo) <= 2000),
  is_favorite        boolean not null default false,
  recipe_hash        text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (user_id, recipe_hash)
);

-- 권한: 로그인 사용자에게만 부여 (anon 에는 부여하지 않음)
revoke all on public.profiles, public.saved_recipes from anon, authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.saved_recipes to authenticated;

-- 행 수준 보안(RLS): 본인 행만 접근
alter table public.profiles enable row level security;
alter table public.saved_recipes enable row level security;

create policy "own profile" on public.profiles
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "own recipes" on public.saved_recipes
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 가입 시 프로필 자동 생성
create schema if not exists private;

create function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();
```
- `updated_at`은 갱신 트리거로 관리한다.
- 스키마 변경은 마이그레이션으로 적용하고, 적용 후 Supabase 보안 어드바이저를 실행한다.

## 7. 시스템 구성
```
[브라우저 supabase-js + publishable 키] ──▶ [Supabase Auth / Data API]  (RLS 적용)
[브라우저] ──▶ [백엔드 /api/recognize, /api/recipes] ──▶ [OpenRouter]
[브라우저] ──▶ [백엔드 /api/account (삭제)] ──secret 키──▶ [Supabase Auth Admin]
```
- 로그인·프로필·레시피 CRUD는 브라우저에서 supabase-js로 직접 처리하며, 접근 제어는 RLS가 담당한다.
- secret 키는 **RLS를 우회**하므로 계정 삭제처럼 관리자 권한이 필요한 작업에만 서버에서 사용한다.

### 환경변수 (`.env`, git 제외)
| 변수 | 용도 | 브라우저 노출 | 상태 |
|---|---|---|---|
| `SUPABASE_URL` | 프로젝트 API 주소 | 가능 | 설정됨 |
| `SUPABASE_SERVICE_ROLE_KEY` | 서버 전용 secret 키(`sb_secret_...`) | **금지** | 설정됨 |
| `SUPABASE_PUBLISHABLE_KEY` | 브라우저용 공개 키(`sb_publishable_...`) | 가능 | **추가 필요** |

- 서버는 브라우저에 `SUPABASE_URL`과 publishable 키만 전달한다. `.env` 전체를 내려보내지 않는다.

## 8. 비기능 요구사항
- 보안: 비밀번호는 Supabase Auth가 처리(직접 저장 금지), HTTPS 전제, XSS 방어(출력 이스케이프), Auth의 요청 제한 설정 확인, RLS 정책 테스트 필수.
- 프라이버시: 이메일·선호 정보는 최소 수집, 개인정보 처리 안내 문구, 계정 삭제 시 완전 삭제. 업로드한 냉장고 사진은 저장하지 않음(Step 1 원칙 유지).
- 성능: 레시피북 목록 1초 이내 로딩(최대 200개 기준), 페이지네이션/무한 스크롤.
- 가용성: 저장 실패 시 로컬 임시 보관 후 재시도 안내. 무료 플랜 프로젝트는 장기간 미사용 시 일시정지될 수 있으므로 접속 실패 시 프로젝트 상태를 확인한다.

## 9. 에러 처리
| 상황 | 동작 |
|---|---|
| 로그인 실패 | "이메일 또는 비밀번호를 확인해 주세요." (계정 존재 여부 노출 금지) |
| 이메일 미인증 | "메일함에서 확인 링크를 눌러 주세요." + 재전송 버튼 |
| 세션 만료 | 재로그인 유도, 작업 중이던 레시피 임시 보존 |
| 저장 중복(Postgres `23505`) | "이미 저장된 레시피예요." |
| 권한 오류(`42501`) | 일반 오류 메시지 표시, 서버 로그로 GRANT/RLS 설정 점검 |
| 네트워크 오류 | 재시도 버튼 |

## 10. 수용 기준
- [ ] 가입 → 메일 확인 → 로그인 → 로그아웃 → 재로그인이 정상 동작한다.
- [ ] 레시피 저장/해제가 되고 내 레시피북에 즉시 반영된다.
- [ ] 다른 계정으로 로그인하면 내 저장 레시피가 보이지 않는다(RLS 검증).
- [ ] 비로그인(anon) 상태에서 두 테이블을 읽거나 쓸 수 없다.
- [ ] 프로필의 식단·기피 재료가 Step 2 옵션 기본값으로 채워진다.
- [ ] 비로그인 저장 시도 → 로그인 후 자동 저장된다.
- [ ] 계정 삭제 시 모든 데이터가 삭제된다.
- [ ] 브라우저 코드와 네트워크 응답에 secret 키가 없다.

## 11. 테스트 계획
- 접속 테스트: `SUPABASE_URL`로 Auth/Data API 호출(키 있음 200, 키 없음 거부), SQL 질의 확인.
- 두 개의 테스트 계정으로 데이터 격리(읽기/수정/삭제 시도) 검증.
- 중복 저장, 대량(200개) 목록, 검색/정렬 동작.
- 세션 만료·네트워크 차단 시나리오.
- 보안 점검: 브라우저에서 secret 키/OpenRouter 키 비노출 확인.

## 12. 리스크 / 열린 질문
- 확인/재설정 메일: Supabase 기본 메일 발송은 제한이 엄격하므로 실제 서비스 전에 커스텀 SMTP 설정이 필요하다.
- 확인 메일의 리다이렉트를 위해 Auth의 Site URL / Redirect URLs를 앱 주소로 설정해야 한다.
- 프로젝트에 기존 `public.todos` 테이블이 RLS 비활성 상태로 있다(2026-12-10 확인). 앱과 무관하다면 RLS 활성화 또는 삭제를 결정해야 한다.
- 향후 확장 후보: 소셜 로그인, 레시피 공유 링크, 냉장고 재료 이력 저장, 추천 피드백(👍/👎) 기반 개인화.
