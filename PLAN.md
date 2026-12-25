# План внедрения универсального Engineering Loop

## Context

Нужно перенести из текущего демо не привязанные к `calculator.ts` файлы, а общий паттерн:

`Orchestrator → Maker → independent Checker → PASS/FAIL`

Orca остаётся интерфейсом для выбора GitHub issue, запуска и наблюдения. OMP является единственным владельцем дочернего worktree и выполняет Maker/Checker-цикл. После PASS OMP возвращает проверенную ветку и отчёт, но не создаёт PR и не меняет issue: финальное GitHub-действие выполняет Orca или пользователь.

## Approach

Рекомендуемая архитектура:

1. **Общий пользовательский пакет OMP** — канонические файлы хранятся в репозитории пакета, а installer размещает skill в `~/.omp/agent/skills/engineering-loop/SKILL.md` и роли в `~/.omp/agent/agents/loop-maker.md` и `loop-checker.md`.
2. **Адаптер в каждом репозитории** — небольшой конфиг, проектные инструкции и детерминированные скрипты подготовки/валидации.
3. **Orca как точка входа** — пользователь выбирает issue и запускает OMP; OMP является единственным владельцем дочернего worktree и Maker/Checker-цикла.
4. **Модели через роли OMP** — Maker по умолчанию использует `@task`, Checker — `@smol`; проект может переопределить agent definition при необходимости.

Общий skill не должен угадывать язык или package manager. Репозиторий обязан явно предоставить команды через адаптер.

Критические Git/state-переходы и запуск trusted validator выполняет dependency-free Node CLI `loopctl.mjs` из общего skill package (`init`, `candidate`, `validate`, `finalize`, `status`), а не свободный текст модели. OMP требует Node.js, поэтому CLI не добавляет проекту runtime-зависимостей.

Project-level `.omp/skills` и `.omp/agents` имеют более высокий приоритет, поэтому отдельный репозиторий сможет локально переопределить общий workflow или модель роли без изменения глобального пакета.

Общие agent definitions ограничивают возможности ролей: Maker получает чтение/редактирование/команды в candidate worktree, но не GitHub act; после commit возвращает SHA/changed files/check results. Checker получает `read` и custom tool `loop_validate`, но не получает shell/edit/write; он передаёт выданный orchestrator-ом opaque run token, возвращает stdout verbatim и structured `PASS|FAIL` с validated SHA. Любое candidate-изменение до или после protected validation обнаруживает `loopctl` и блокирует PASS.

Trust boundary: перед созданием worktree `loopctl` фиксирует `baseCommit = HEAD` и извлекает adapter config, prepare и validator из этой Git-ревизии в runtime-каталог. Custom tool `loop_validate` принимает run token, выводит repo root из session context, проверяет token against signed runtime state и только затем вызывает trusted `loopctl validate`.

## Proposed contract

Версионированный адаптер `.omp/engineering-loop.json`:

```json
{
  \"schemaVersion\": 1,
  \"projectRoot\": \".\",
  \"branchPrefix\": \"agent/\",
  \"prepare\": \"scripts/loop-prepare.sh\",
  \"validate\": \"scripts/loop-validate.sh\",
  \"protectedPaths\": [
    \".omp/engineering-loop.json\",
    \"scripts/loop-prepare.sh\",
    \"scripts/loop-validate.sh\"
  ],
  \"finalAction\": \"report\"
}
```

Проектный контракт:

```text
.omp/
  AGENTS.md
  engineering-loop.json
scripts/
  loop-prepare.sh
  loop-validate.sh
```

- До любых Git/worktree-изменений orchestrator убеждается, что adapter config/prepare/validate отслеживаются в `baseCommit`, валидирует config по schema и сохраняет их trusted copies вместе с SHA-256.
- Trusted `loop-prepare.sh <worktree>` устанавливает зависимости только внутри нового worktree и возвращает ненулевой exit code при ошибке.
- `loopctl validate` запускает trusted `loop-validate.sh <worktree> <task-file>` как единственный источник PASS/FAIL, требует машинно-читаемые `VALIDATION_RESULT`/`FAILURES` и атомарно сохраняет evidence JSON.
- `AGENTS.md` содержит правила проекта; Maker также использует уже обнаруженные project-level skills.
- Нормализованный task JSON содержит `id`, `title`, `body`, `acceptanceCriteria[]`, `sourceUrl` и опциональный `allowedPaths[]`; Orca передаёт эти данные в prompt, общий skill не опрашивает GitHub повторно.
- Каждый запуск получает уникальные branch/worktree/run-state paths. Maker коммитит исправление до Checker; orchestrator требует `candidateCommit != baseCommit`, clean worktree, branch `HEAD == candidateCommit` и descendant relationship. После PASS worktree удаляется обычным `git worktree remove`, а ветка остаётся указывать на проверенный SHA. После FAIL или interruption ветка и worktree сохраняются для диагностики; следующий запуск предлагает resume/cleanup вместо `-D`/`--force`.
- Перед Checker orchestrator сравнивает candidate с `baseCommit`; любое изменение `protectedPaths` даёт FAIL до запуска валидатора. В v1 инфраструктурные изменения выполняются только отдельным adapter-bootstrap, не обычной issue.
- Если задача задаёт `allowedPaths`, orchestrator также отклоняет любые candidate-изменения вне этого списка; demo ограничивается `demo-app/src/calculator.ts`, pilot lockfile — `.gitignore` и `pubspec.lock`.
- `loopctl validate` фиксирует `candidateCommit` и clean-state до процесса и повторно проверяет `HEAD`, tracked/untracked non-ignored changes и trusted hashes после него. `loop_validate` возвращает stdout; Checker обязан вывести его verbatim. `loopctl finalize` разрешает PASS только если deterministic evidence и Checker attestation относятся к тому же SHA.

Runtime-state хранится в игнорируемом `.omp/runtime/engineering-loop/<run-id>/`; config, task JSON, Maker report и Checker report не смешиваются с `state/loop-state.md` учебного demo.

## Files to modify

Общий пакет устанавливается один раз на пользовательском уровне OMP. В текущем репозитории его канонический source и installer предлагается хранить отдельно от demo-адаптера:

- `engineering-loop/skills/engineering-loop/SKILL.md` — общий orchestrator.
- `engineering-loop/skills/engineering-loop/bin/loopctl.mjs` — детерминированные config/task checks, trusted snapshot, worktree lifecycle, candidate commit verification и finalize.
- `engineering-loop/agents/loop-maker.md` — общая роль Maker с `model: \"@task\"`.
- `engineering-loop/tools/loop-validate.js` — custom tool с обязательным opaque `runToken`, привязанный к repo-local runtime state; `.js` требуется текущим OMP filesystem discovery.
- `engineering-loop/agents/loop-checker.md` — общая verification-only (`tools: read,loop_validate`) роль Checker с `model: \"@smol\"`.
- `engineering-loop/schemas/engineering-loop.schema.json` — контракт адаптера.
- `engineering-loop/tests/loopctl.test.mjs` — изолированные `node:test` сценарии init/PASS/FAIL/tamper/dirty/interruption.
- `engineering-loop/scripts/install.sh` — идемпотентная установка/обновление в `~/.omp/agent/skills` и `~/.omp/agent/agents`; одинаковая версия является no-op, конфликт по умолчанию останавливает установку, а `--force` предварительно создаёт timestamped backup.
- `engineering-loop/VERSION` — версия общего пакета/контракта.

В текущем demo-репозитории ожидаются изменения:

- `.omp/skills/loop-demo/SKILL.md` — удалить demo-копию; `scripts/loop-demo.sh` вызывает установленный `/skill:engineering-loop`.
- `.omp/agents/maker.md` и `.omp/agents/checker.md` — удалить demo-привязанные overrides, чтобы использовались общие user-level роли.
- `.omp/AGENTS.md` — оставить только команды и ограничения demo-проекта.
- `.omp/engineering-loop.json` — добавить адаптер с `branchPrefix: \"fix/\"`.
- `.gitignore` — игнорировать `.omp/runtime/engineering-loop/`.
- `scripts/loop-prepare.sh` — устанавливать locked dependencies внутри переданного worktree.
- `scripts/loop-validate.sh` — вернуть стандартизированный PASS/FAIL для тестов, build и acceptance criterion.
- `scripts/loop-demo.sh` — стать только offline fixture launcher; удалить token injection, MCP config swapping и legacy live mode.
- `.omp/mcp.json`, `.omp/mcp.json.template`, `.env.example` — удалить из demo как больше не используемую OMP-owned GitHub интеграцию.
- `README.md` — описать установку общего пакета, offline demo и реальный Orca → issue context → OMP → Maker → Checker flow без проверки project GitHub MCP.

В `/Users/nkovelin/Documents/Projects/wellspring-main` ожидаются изменения:

- `.omp/AGENTS.md` — перенести актуальные Flutter-команды и сослаться на существующие `.agents/skills/flutter-expert` и `dart-expert`.
- `.omp/engineering-loop.json` — подключить общий контракт без локальной копии orchestrator/roles.
- `scripts/loop-prepare.sh` — проверить Flutter SDK и выполнить `flutter pub get`.
- `scripts/loop-validate.sh` — выполнить `flutter analyze`, `flutter test` и issue-specific acceptance checks.
- `.gitignore` — игнорировать `.omp/runtime/`; в рамках пилотной issue перестать игнорировать `pubspec.lock`.
- `pubspec.lock` — добавить в Git через пилотную issue для воспроизводимого дочернего worktree.
- GitHub issue в `I1eanch/WellSpring` — безопасная пилотная задача о tracked `pubspec.lock`; создаётся Orca/пользователем, не общим skill.

## Reuse

- `.omp/skills/loop-demo/SKILL.md` — последовательность discover/isolate/delegate/verify/act и cleanup.
- `.omp/agents/maker.md` — запрет Maker создавать PR и менять issue.
- `.omp/agents/checker.md` — независимость Checker и verbatim-отчёт валидатора.
- `scripts/validate-fix.sh` — детерминированный PASS/FAIL и машинно-читаемый вывод.
- `scripts/loop-demo.sh` — переиспользовать только patterns инициализации state/fixture и запуска OMP; MCP swapping/live-mode удалить согласно новой границе ответственности.
- OMP user/project agent precedence — проектный `.omp/agents` может переопределить пользовательскую роль.
- OMP skill discovery — общий skill может быть user-level, локальный skill с тем же именем имеет приоритет.
- `/Users/nkovelin/Documents/Projects/wellspring-main/.agents/skills/flutter-expert/SKILL.md` и `dart-expert/SKILL.md` — существующие проектные правила Flutter/Dart, доступные Maker без копирования.

## Steps

- [x] Зафиксировать владельца GitHub/PR-действий, способ поставки и второй пилот: user-level OMP package; GitHub act остаётся за Orca/пользователем; пилот — WellSpring.
- [ ] Описать JSON Schema адаптера, task JSON и structured outputs Maker/Checker.
- [ ] Реализовать общий orchestrator, общие роли, dependency-free `loopctl.mjs` с `node:test` и идемпотентный installer с version/conflict handling.
- [ ] Провести lifecycle/trust gates через `loopctl`: preflight до Git, trusted scripts из `baseCommit`, обязательный candidate commit/clean worktree, protected/allowed-path diff, custom-tool validation evidence, verbatim output и безопасный finalize по одному SHA.
- [ ] Перевести demo на общий user-level skill и project adapter, удалить локальные roles/skill и legacy OMP GitHub/MCP live mode, сохранить offline fixture.
- [ ] Обновить README: установка, model roles, offline demo, Orca launch/hand-off и reset без ложного MCP pre-flight.
- [ ] Проверить demo-сценарии PASS, FAIL, interruption, повторный запуск, cleanup и model routing.
- [ ] В отдельном adapter-bootstrap worktree добавить WellSpring config/prepare/validate/AGENTS и `.omp/runtime/` ignore, не затрагивая dirty checkout.
- [ ] После review/merge bootstrap создать согласованную GitHub issue о `pubspec.lock` через Orca/пользовательский слой.
- [ ] Запустить Orca → OMP pilot; убедиться, что общий skill оставил проверенную ветку и не создал PR/не изменил issue.

## Rollout safety

- Не выполнять `git reset`, `git clean` или перенос текущих незакоммиченных файлов между worktree.
- Текущие изменения `wellspring-main` в `ios/Runner*`, `.serena/` и `testsprite_tests/` считаются пользовательскими и находятся вне scope.
- Общий installer сначала делает dry-run/сравнение и не перезаписывает существующие user-level skills/agents без явного `--force`.
- WellSpring pilot имеет два gate: сначала adapter-bootstrap review/merge, затем отдельная GitHub issue и engineering-loop run.
- Общий skill никогда не делает `git branch -D`, `git worktree remove --force`, `git push`, create/close issue или create PR.

## Verification

- Полный offline demo из чистого состояния: issue найдена, зависимости установлены в worktree, Maker меняет код, Checker возвращает PASS, worktree очищен.
- Runtime unit tests: `node --test engineering-loop/tests/loopctl.test.mjs` проходят без npm install и покрывают invalid schema, branch collision, dirty candidate, protected/allowed path tamper, SHA change after Checker и idempotent finalize.
- FAIL-сценарий: валидатор отклоняет изменение, PR/закрытие issue не выполняются, причина сохраняется.
- Tamper-сценарий: Maker меняет candidate `loop-validate.sh` или config; orchestrator возвращает FAIL по protected paths, а Checker не исполняет изменённый файл.
- Checker isolation: agent definition не выдаёт shell/edit/write; custom tool принимает только token текущего run, выводит repo из session context и не исполняет пользовательскую команду; несовпадение evidence/attestation SHA блокирует finalize.
- Commit-сценарий: Maker без commit или с dirty worktree не допускается к Checker; после PASS удаляется только clean worktree, сохранённая ветка и отчёт указывают на тот же validated commit SHA.
- Interrupted-сценарий: следующий запуск восстанавливает временную конфигурацию и не конфликтует со старой веткой/worktree.
- Model routing: Maker и Checker фактически запускаются на выбранных role aliases.
- Orca smoke test: запуск из Orca не создаёт второй конкурирующий worktree и показывает терминал OMP.
- Второй репозиторий использует тот же общий skill без копирования его логики; меняются только adapter/config/AGENTS.md.
- Flutter pilot: `flutter pub get`, `flutter analyze` и `flutter test` выполняются для candidate commit в новом worktree; PASS удаляет worktree, оставляет ветку на validated SHA, но не создаёт PR и не меняет issue.
- WellSpring baseline gate: до создания pilot issue trusted `flutter analyze` и `flutter test` проходят на adapter-bootstrap base; при красном baseline запуск issue откладывается, правила Checker не ослабляются.
- Installation: повторный запуск installer не меняет файлы; конфликт без `--force` завершается до записи; OMP обнаруживает `/skill:engineering-loop`, `loop-maker` и `loop-checker`.

## Decisions

- Общий skill и роли устанавливаются на пользовательском уровне OMP и используются всеми репозиториями.
- Проектные `.omp` definitions имеют право локально переопределить skill/agent с тем же именем.
- Orca передаёт выбранную задачу и наблюдает; OMP владеет только дочерним worktree и Maker/Checker-циклом.
- Demo-адаптер переопределяет общий пример и использует `branchPrefix: \"fix/\"`, сохраняя обязательную конвенцию `.omp/AGENTS.md`; WellSpring использует `agent/`.
- После PASS OMP возвращает имя ветки, отчёт Maker и вердикт Checker; PR и update/close issue выполняет Orca или пользователь.
- Переносимость подтверждается текущим demo и `/Users/nkovelin/Documents/Projects/wellspring-main` (`I1eanch/WellSpring`).
- Пилотная issue создаётся после merge adapter-bootstrap; действие разрешено, но выполняется через Orca/пользовательский GitHub-слой, не общим skill.

### WellSpring pilot issue acceptance

- Удалить правило `pubspec.lock` из `.gitignore`.
- Добавить сгенерированный `pubspec.lock` в Git без иных product-code изменений.
- `git check-ignore pubspec.lock` не считает файл игнорируемым, а `git ls-files --error-unmatch pubspec.lock` успешно его находит.
- Trusted validator успешно выполняет `flutter pub get --enforce-lockfile`, `flutter analyze` и `flutter test`.
- `allowedPaths` ограничен `.gitignore` и `pubspec.lock`.


## Outcome

- Общий package, demo adapter, trusted custom tool и hardened lifecycle реализованы и проверены.
- WellSpring adapter-bootstrap прошёл Standards/Spec review и объединён через PR #2 (`335b1a8`).
- `flutter test` на WellSpring baseline: 18 tests passed.
- `flutter analyze` на WellSpring baseline: exit 1, 298 существующих warning/info.
- В соответствии с baseline gate pilot issue не создана и Orca → OMP pilot не запущен:
  строгие правила Checker не ослаблены.