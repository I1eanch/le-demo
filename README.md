# Engineering Loop для OMP

Engineering Loop — это управляемый процесс разработки, в котором один AI-агент реализует задачу, другой независимо проверяет результат, а детерминированный CLI следит за Git-состоянием и границами доверия.

Главный результат успешного цикла:

```text
проверенный commit SHA + опубликованная candidate-ветка + открытый GitHub PR + evidence
```

Система подходит для учебных демонстраций и для реальных репозиториев, где AI разрешено менять код, но результат должен пройти независимую и воспроизводимую проверку.

## Быстрый старт

Если проект уже содержит `.omp/engineering-loop.json`:

```text
1. Создайте task JSON в .omp/runtime/.
2. Откройте OMP в чистом workspace проекта.
3. Вызовите /skill:engineering-loop и передайте абсолютный путь к task JSON.
4. После PASS получите candidate branch, проверенный commit SHA и URL созданного PR.
5. Проверьте PR и примите человеческое решение только о merge.
```

Если adapter ещё не добавлен:

```text
1. Установите общий пакет: ./engineering-loop/scripts/install.sh
2. В отдельном чистом bootstrap worktree вызовите /skill:engineering-loop-bootstrap.
3. Проверьте созданные config/prepare/validate/AGENTS и baseline.
4. Проведите adapter через отдельный commit, review и merge.
5. Только после merge запускайте обычную задачу.
```

Навигация:

- [Установка общего пакета](#установка-общего-пакета)
- [Подключение нового проекта](#часть-1-подключение-нового-проекта)
- [Project adapter](#часть-2-project-adapter)
- [Подготовка task JSON](#часть-3-подготовка-задачи)
- [Запуск через Orca или OMP](#часть-4-запуск-обычной-задачи)
- [Внутренний lifecycle](#что-происходит-внутри-обычного-цикла)
- [Trust boundary](#почему-maker-не-может-проверить-сам-себя)
- [FAIL, interruption и cleanup](#что-происходит-при-fail-или-interruption)
- [Offline demo](#учебное-offline-demo)
- [Частые проблемы](#частые-проблемы)

## Зачем нужна система

Обычный AI-агент может написать код и затем сам сообщить, что всё работает. Это удобно, но такой отчёт нельзя считать независимой проверкой.

Engineering Loop разделяет ответственность:

- **Orchestrator** управляет последовательностью шагов;
- **Maker** изменяет код и создаёт candidate commit;
- **Checker** не пишет код и не запускает произвольные shell-команды;
- **validator проекта** определяет реальные критерии PASS/FAIL;
- **`loopctl`** проверяет Git-состояние, пути, commit SHA и evidence;
- **человек или Orca** выбирает задачу и принимает решение о merge готового PR.

Система намеренно не:

- выбирает GitHub issue самостоятельно;
- закрывает или обновляет issue;
- объединяет PR;
- выполняет force push;
- угадывает команды тестирования проекта;
- позволяет Maker менять правила собственной проверки.

## Общая схема

```text
Человек / Orca
      |
      | выбирает задачу и передаёт task JSON
      v
OMP Orchestrator: /skill:engineering-loop
      |
      | loopctl init
      v
Изолированный candidate worktree
      |
      +--> Maker (@task)
      |      меняет разрешённые файлы
      |      запускает project checks
      |      создаёт commit
      |
      | loopctl candidate
      | проверяет SHA, clean worktree и diff
      v
Checker (@smol)
      |
      | только read + loop_validate
      v
Trusted validator из baseCommit
      |
      +--> FAIL: сохранить worktree, ветку и диагностику
      |
      +--> PASS: evidence + attestation для того же SHA
                       |
                       | loopctl finalize
                       v
              push exact attested SHA,
              создать или переиспользовать PR,
              проверить PR head/base,
              удалить candidate worktree
                       |
                       v
              Человек проверяет PR
              и решает только вопрос merge
```

## Основные компоненты

| Компонент | Назначение |
|---|---|
| `/skill:engineering-loop-bootstrap` | Один раз создаёт adapter для нового проекта |
| `/skill:engineering-loop` | Запускает Maker → Checker цикл для конкретной задачи |
| `loop-maker` | Меняет код только в candidate worktree и создаёт commit |
| `loop-checker` | Независимо вызывает только trusted validation tool |
| `loopctl.mjs` | Управляет lifecycle, Git-проверками, evidence, exact-SHA push и созданием PR |
| `loop-bootstrap.mjs` | Безопасно создаёт project adapter |
| `loop_validate` | Доступный Checker custom tool, привязанный к run token |
| `.omp/engineering-loop.json` | Версионированная конфигурация adapter-а |
| `.omp/AGENTS.md` | Правила конкретного проекта |
| `scripts/loop-prepare.sh` | Подготовка зависимостей в изолированном worktree |
| `scripts/loop-validate.sh` | Единственный проектный источник PASS/FAIL |

## Требования

- Node.js 18 или новее;
- Git с поддержкой worktree;
- Oh My Pi (`omp`);
- toolchain самого проекта: Flutter, npm, Python, Rust и так далее;
- доверенный локальный репозиторий;
- GitHub CLI (`gh`), выполненный `gh auth login` и право push в целевой репозиторий для режима `pull-request`.

Важно: prepare, test и build-команды выполняют код проекта с правами текущего пользователя. Изолированный worktree защищает исходный checkout от файловых изменений, но не является системной песочницей.

## Установка общего пакета

Из корня этого репозитория:

```bash
./engineering-loop/scripts/install.sh
```

Установщик размещает в `~/.omp/agent/`:

```text
skills/
  engineering-loop/
  engineering-loop-bootstrap/
agents/
  loop-maker.md
  loop-checker.md
tools/
  loop-validate.js
engineering-loop.version
```

Проверить установленную версию:

```bash
cat ~/.omp/agent/engineering-loop.version
```

Повторная установка той же версии является no-op:

```text
engineering-loop <version> already installed
```

Если при обновлении найдены изменённые пользовательские файлы, installer остановится. После review можно разрешить замену:

```bash
./engineering-loop/scripts/install.sh --force
```

Перед заменой будут созданы файлы вида:

```text
SKILL.md.backup.20260722123456
```

## Два разных процесса

Не смешивайте подключение проекта и выполнение обычной задачи.

```text
Новый проект:
bootstrap -> baseline -> review -> commit -> adapter PR -> merge -> stop

Обычная задача:
task JSON -> Maker -> Checker -> exact-SHA push -> PR -> human merge decision
```

Основной skill не создаёт validator автоматически. Если `.omp/engineering-loop.json` отсутствует, `/skill:engineering-loop` остановится и предложит сначала выполнить bootstrap.

---

## Часть 1. Подключение нового проекта

Bootstrap выполняется один раз на отдельной чистой ветке или в отдельном Orca workspace.

### Что создаёт bootstrap

```text
.omp/
  engineering-loop.json
  AGENTS.md
scripts/
  loop-prepare.sh
  loop-validate.sh
.gitignore                   добавляется .omp/runtime/
```

Поддерживается начальная генерация для:

- Flutter;
- Node.js;
- Python;
- Rust.

Это стартовые шаблоны. Перед merge человек обязан проверить команды и дополнить `.omp/AGENTS.md` правилами проекта.

### Запуск через OMP

Откройте терминал в **чистом корне Git worktree** и вызовите:

```text
/skill:engineering-loop-bootstrap
```

Skill определит `origin/HEAD`. Если remote HEAD недоступен, он потребует явную базовую ветку и запустит:

```bash
node ~/.omp/agent/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs \
  --repo . \
  --base-branch <base-branch>
```

### Запуск CLI напрямую

Предварительный просмотр без записи:

```bash
node ~/.omp/agent/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs \
  --repo . \
  --base-branch <base-branch> \
  --dry-run
```

Обычный запуск:

```bash
node ~/.omp/agent/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs \
  --repo . \
  --base-branch <base-branch>
```

Если в монорепозитории найдено несколько типов:

```bash
node ~/.omp/agent/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs \
  --repo . \
  --base-branch <base-branch> \
  --type node
```

Доступные типы:

```text
flutter | node | python | rust
```

Дополнительные опции:

| Опция | Поведение |
|---|---|
| `--dry-run` | Показывает план, ничего не записывает и не запускает |
| `--no-baseline` | Создаёт adapter, но не выполняет prepare/validation |
| `--force` | Заменяет конфликтующие generated files после создания backup |
| `--type <type>` | Явно выбирает один из обнаруженных типов |
| `--base-branch <branch>` | Явно задаёт базовую ветку будущих PR |
| `--remote <name>` | Задаёт Git remote для push, по умолчанию `origin` |
| `--report-only` | Отключает публикацию для offline/demo adapter-а |

Без `--base-branch` bootstrap использует только `refs/remotes/<remote>/HEAD`. Если этот ref отсутствует, CLI останавливается: он не подставляет текущую feature/workspace-ветку как базу PR.

`--force` нельзя использовать автоматически. Сначала прочитайте конфликтующий файл и убедитесь, что его действительно нужно заменить.

### Safety checks bootstrap-а

До записи файлов bootstrap проверяет:

- путь указывает на canonical Git root, а не на вложенную папку;
- worktree чистый;
- тип проекта обнаружен однозначно;
- базовая ветка будущего PR задана явно или однозначно получена из remote HEAD;
- настроенная remote base branch действительно существует;
- project metadata и destination paths не являются symlink;
- существующие generated files либо совпадают, либо явно разрешены через `--force`;
- все конфликты известны до первой записи.

Запись adapter-файлов транзакционная. При ошибке выполняется rollback.

### Как проходит baseline

Bootstrap не запускает команды в исходном checkout:

```text
clean source checkout
        |
        +--> disposable detached Git worktree
                |
                +--> generated adapter
                +--> loop-prepare.sh
                +--> loop-validate.sh
                +--> clean-state comparison
                |
                +--> worktree удаляется
```

PASS возможен только если:

- prepare завершился с exit code `0`;
- validator завершился с exit code `0`;
- generated policy files не изменились;
- команды не оставили неожиданный tracked или untracked diff;
- временный worktree успешно удалён.

Baseline FAIL не означает, что bootstrap сломан. Обычно это означает, что шаблон команд нужно адаптировать под проект или что исходный проект уже не проходит выбранную quality policy.

### Что делать после bootstrap

1. Прочитать `.omp/engineering-loop.json`.
2. Проверить команды в `scripts/loop-prepare.sh`.
3. Проверить критерии в `scripts/loop-validate.sh`.
4. Дополнить `.omp/AGENTS.md`.
5. Если generated baseline уже прошёл и файлы не менялись, закоммитить adapter в отдельную bootstrap-ветку.
6. Если вы вручную изменили config или scripts, сначала закоммитить изменения, затем проверить именно committed-версию в отдельном disposable worktree или CI. `loop-bootstrap` не перезапускается поверх dirty или конфликтующего custom adapter-а.
7. Провести обычный review/PR.
8. Объединить adapter в основную ветку.
9. Только после merge запускать первую product-задачу.

Bootstrap намеренно не создаёт commit или PR и не продолжает выполнение issue в том же run.

---

## Часть 2. Project adapter

### `.omp/engineering-loop.json`

Пример:

```json
{
  "schemaVersion": 1,
  "projectRoot": ".",
  "branchPrefix": "agent/",
  "prepare": "scripts/loop-prepare.sh",
  "validate": "scripts/loop-validate.sh",
  "protectedPaths": [
    ".omp/engineering-loop.json",
    "scripts/loop-prepare.sh",
    "scripts/loop-validate.sh"
  ],
  "finalAction": "pull-request",
  "pullRequest": {
    "provider": "github",
    "remote": "origin",
    "baseBranch": "main"
  }
}
```

Поля:

| Поле | Значение |
|---|---|
| `schemaVersion` | Версия контракта adapter-а |
| `projectRoot` | В версии 1 должен быть `.` |
| `branchPrefix` | Префикс candidate-веток, например `agent/` |
| `prepare` | Относительный путь к trusted prepare script |
| `validate` | Относительный путь к trusted validator |
| `protectedPaths` | Файлы policy, которые Maker не может менять |
| `finalAction` | `pull-request` автоматически публикует PASS; `report` оставляет локальную ветку для offline/demo |
| `pullRequest.provider` | В текущей версии только `github` |
| `pullRequest.remote` | Git remote для exact-SHA push |
| `pullRequest.baseBranch` | Целевая базовая ветка PR |

Config, prepare и validate должны быть tracked в Git и присутствовать в `baseCommit`.

### Контракт prepare

```bash
scripts/loop-prepare.sh <worktree>
```

Prepare должен:

- устанавливать зависимости только внутри переданного worktree;
- использовать lockfile, если он принят в проекте;
- завершаться ненулевым кодом при ошибке;
- не менять parent checkout;
- не оставлять неожиданные неигнорируемые файлы.

### Контракт validator

```bash
scripts/loop-validate.sh <worktree> <task-json>
```

Validator должен:

- запускать обязательные тесты, сборку, analyzer или другие quality gates;
- проверять acceptance criteria, если проект умеет делать это детерминированно;
- агрегировать ошибки;
- возвращать ненулевой exit code при FAIL;
- печатать машинно-читаемый результат.

PASS:

```text
VALIDATION_RESULT: PASS
FAILURES: none
```

FAIL:

```text
VALIDATION_RESULT: FAIL
FAILURES: test-failure,build-failure
```

Maker не должен менять validator внутри обычной задачи. Изменение quality policy выполняется отдельным adapter/validator PR.

---

## Часть 3. Подготовка задачи

Engineering Loop не выбирает и не изменяет GitHub issue. Orca или пользователь заранее создаёт нормализованный task JSON; после PASS `loopctl finalize` обращается к GitHub только для публикации ветки и PR. Он никогда не вызывает API issue: при `sourceIssue.closeOnMerge: true` в PR добавляется `Closes #N`, и issue закроется только после human merge.

Пример:

```json
{
  "id": "ISSUE-42",
  "title": "Исправить расчёт итоговой суммы",
  "body": "Функция возвращает разность вместо суммы.",
  "acceptanceCriteria": [
    "Тесты проходят",
    "add(2, 3) возвращает 5"
  ],
  "sourceUrl": "https://github.com/example/project/issues/42",
  "sourceIssue": {
    "provider": "github",
    "repository": "example/project",
    "number": 42,
    "closeOnMerge": true
  },
  "allowedPaths": [
    "src/calculator.ts",
    "tests/calculator.test.ts"
  ]
}
```

Обязательные поля:

- `id`;
- `title`;
- `body`;
- `acceptanceCriteria[]`;
- `sourceUrl`.

`allowedPaths[]` опционален, но для управляемого цикла его рекомендуется задавать. Любое изменение вне разрешённых путей заблокирует candidate до Checker.

`sourceIssue` опционален и имеет строго поля `provider: "github"`, `repository: "owner/repo"`, положительный `number` и boolean `closeOnMerge`. При `closeOnMerge: true` `sourceUrl` обязан быть canonical GitHub issue URL того же repository и number; в `pull-request` режиме этот repository сравнивается с PR без учёта ASCII-регистра, а в `report` режиме linkage не публикуется. `body` не может содержать GitHub auto-close directives (`Closes`, `Fixes`, `Resolves` и варианты): Loop генерирует единственную closing-строку сам.

Task JSON удобно хранить в игнорируемом runtime-каталоге:

```text
.omp/runtime/task-ISSUE-42.json
```

Не помещайте в task JSON токены, пароли и другие секреты.

---

## Часть 4. Запуск обычной задачи

### Через Orca

Рекомендуемый процесс:

1. Выберите GitHub issue в Orca.
2. Создайте или откройте отдельный workspace от актуальной основной ветки.
3. Убедитесь, что adapter уже merged.
4. Создайте task JSON в `.omp/runtime/`.
5. Откройте OMP-терминал в этом workspace.
6. Передайте OMP путь к task JSON.

Пример hand-off:

```text
/skill:engineering-loop

Используй task JSON:
/absolute/path/to/project/.omp/runtime/task-ISSUE-42.json

Выполни полный Maker -> independent Checker цикл.
После PASS создай PR через finalize, но не выполняй merge и не меняй GitHub issue.
Верни проверенную ветку, candidate commit SHA и URL PR.
```

Orca остаётся интерфейсом выбора задачи и управления workspace. OMP выполняет инженерный цикл и автоматически создаёт PR только после подтверждённого PASS. Человек проверяет этот PR и принимает решение о merge.

### Через OMP без Orca

Из корня репозитория:

```text
/skill:engineering-loop Use task JSON at /absolute/path/task.json, create a PR after PASS, and never merge it or update the issue.
```

Если adapter отсутствует, skill остановится и предложит `/skill:engineering-loop-bootstrap`.

---

## Что происходит внутри обычного цикла

### 1. `loopctl init`

Orchestrator запускает:

```bash
node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs \
  init \
  --repo . \
  --task /absolute/path/task.json
```

`loopctl`:

1. проверяет adapter и task JSON до Git-изменений;
2. фиксирует `baseCommit = HEAD`;
3. для `pull-request` проверяет `gh` authentication, push permission и единственный fetch/push target одного GitHub-репозитория;
4. требует, чтобы `baseCommit` точно совпадал с текущим SHA настроенной remote base branch;
5. читает config, prepare и validate именно из `baseCommit`;
6. сохраняет trusted copies и SHA-256;
7. создаёт случайный opaque run token;
8. создаёт отдельную candidate-ветку и worktree;
9. запускает trusted prepare.

### 2. Maker

Maker получает:

- task JSON;
- candidate worktree;
- имя ветки;
- project instructions.

Maker не получает run token.

Maker:

1. читает `.omp/AGENTS.md`;
2. меняет только разрешённые task paths;
3. запускает project checks;
4. коммитит результат;
5. возвращает commit SHA, changed paths и command output.

Maker не создаёт PR, не обновляет issue и не меняет parent checkout.

### 3. `loopctl candidate`

После Maker:

```bash
node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs \
  candidate \
  --repo . \
  --token <run-token>
```

Candidate принимается только если:

- существует новый commit;
- `candidateCommit != baseCommit`;
- candidate является потомком `baseCommit`;
- candidate worktree остаётся символически привязан к ожидаемой candidate-ветке и не находится в detached HEAD;
- ref этой ветки и worktree `HEAD` точно равны candidate SHA;
- worktree чистый;
- `protectedPaths` не изменены;
- все changed paths входят в `allowedPaths`, если список задан.

### 4. Checker и `loop_validate`

Checker получает только:

- opaque run token;
- candidate commit SHA.

У Checker доступны:

```text
read
loop_validate
```

У него нет shell, edit или write. Checker не может исправить код или изменить validator.

`loop_validate`:

1. находит repo-local runtime state по token;
2. сверяет token и candidate SHA;
3. запускает trusted validator;
4. повторно проверяет candidate и clean state;
5. сохраняет `evidence.json`;
6. при PASS создаёт token-bound `attestation.json`.

Checker обязан вернуть validator stdout дословно и сообщить `VERDICT: PASS` только для проверенного SHA.

### 5. `loopctl finalize`

```bash
node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs \
  finalize \
  --repo . \
  --token <run-token>
```

Finalize:

- сверяет evidence, attestation и их hashes;
- требует один и тот же candidate SHA во всех артефактах;
- повторно проверяет expected branch, clean worktree и protected/allowed paths;
- выполняет обычный, не force, push точного attested SHA;
- отклоняет remote candidate branch, если она указывает на другой SHA;
- создаёт новый либо переиспользует подходящий открытый GitHub PR;
- проверяет PR head SHA, head branch, base branch и base SHA;
- сохраняет состояние публикации до удаления worktree;
- поддерживает безопасный повтор `finalize` после interruption;
- никогда не выполняет merge и не изменяет issue.

После успешного finalize:

- candidate worktree удаляется обычным `git worktree remove`;
- локальная и remote candidate-ветки указывают на проверенный SHA;
- пользователю возвращаются branch, candidate SHA, номер и URL PR;
- окончательное решение о merge остаётся человеку.

---

## Почему Maker не может проверить сам себя

Trust boundary строится не только на prompts.

```text
baseCommit
   |
   +--> adapter config
   +--> prepare script
   +--> validator script
             |
             +--> trusted copies + hashes
                        |
Maker candidate --------+------> protected/allowed diff checks
                        |
Checker token ----------+------> evidence for exact SHA
                                   |
                                   +--> attestation
                                           |
                                           +--> finalize same SHA
```

Основные гарантии:

1. Validator берётся из `baseCommit`, а не из worktree Maker-а.
2. Adapter и validator входят в `protectedPaths`.
3. Checker не имеет инструментов изменения кода.
4. PASS привязан к opaque token и одному SHA.
5. Любое изменение candidate до или после validation блокирует finalize.
6. В remote пушится exact attested SHA без force; конфликтующий remote ref блокирует публикацию.
7. PR считается созданным только после проверки его head/base metadata.
8. Merge и изменение issue не входят в полномочия Engineering Loop.
9. Текстовый ответ агента сам по себе не является доказательством PASS.

---

## Роли и модели

По умолчанию:

| Роль | Модель | Инструменты |
|---|---|---|
| Maker | `@task` | `read`, `edit`, `bash` |
| Checker | `@smol` | `read`, `loop_validate` |

Модель выбирается через agent definition, а не внутри task prompt.

Проект может переопределить роли через project-level `.omp/agents/`, но такое изменение является изменением trust policy и должно проходить review.

---

## Runtime state и диагностика

Каждый run получает отдельный каталог:

```text
.omp/runtime/engineering-loop/<run-token>/
  state.json
  task.json
  trusted/
  evidence.json       появляется после validation
  attestation.json    появляется после подтверждённого PASS
```

`state.json` записывается через временный файл и atomic rename. После создания PR сначала сохраняется статус `published`; только затем проверяются remote/PR ещё раз и удаляется candidate worktree. Это позволяет безопасно повторить `finalize` после interruption.

Runtime игнорируется Git и не смешивается с product code.

Посмотреть состояние run:

```bash
node ~/.omp/agent/skills/engineering-loop/bin/loopctl.mjs \
  status \
  --repo . \
  --token <run-token>
```

В `state.json` можно найти:

- `baseCommit`;
- candidate branch;
- worktree path;
- prepare output;
- candidate commit;
- changed paths;
- текущий lifecycle status;
- publication metadata: GitHub repository, remote/base, точный candidate SHA, номер и URL PR;
- признак finalize.

## Что происходит при FAIL или interruption

При FAIL, dirty candidate, protected-path violation, ошибке публикации или interruption система не удаляет candidate worktree и ветку автоматически.

Это позволяет:

- прочитать validator output;
- посмотреть незакоммиченные изменения;
- исследовать candidate commit;
- продолжить run с тем же token;
- осознанно выполнить cleanup.

Не удаляйте ветку сразу: сначала проверьте, нет ли в ней нужного результата.

## Cleanup неуспешного run

Сначала:

```bash
git worktree list
git -C /path/to/candidate-worktree status --short
git -C /path/to/candidate-worktree diff
```

Сохраните нужный diff или commit. Затем удалите worktree обычным способом:

```bash
git worktree remove /path/to/candidate-worktree
```

Если worktree грязный и вы осознанно решили выбросить изменения:

```bash
git worktree remove --force /path/to/candidate-worktree
```

После удаления worktree можно удалить ненужную ветку:

```bash
git branch -D agent/ISSUE-42
```

И runtime конкретного запуска:

```bash
rm -rf .omp/runtime/engineering-loop/<run-token>
git worktree prune
```

`--force` и `branch -D` никогда не должны выполняться автоматически без решения человека.

---

## Учебное offline demo

Этот репозиторий содержит намеренную ошибку:

```text
demo-app/src/calculator.ts
```

До запуска цикла тест должен падать:

```bash
cd demo-app
npm ci
npm test -- --run
```

Запуск полного demo из корня:

```bash
DEMO_MODE=true ./scripts/loop-demo.sh
```

Launcher:

1. читает `fixtures/demo-issues.json`;
2. создаёт нормализованный task JSON;
3. вызывает установленный `/skill:engineering-loop`;
4. ограничивает изменение файлом `demo-app/src/calculator.ts`.

После PASS:

- исходная ветка остаётся с намеренной ошибкой;
- candidate worktree удалён;
- ветка `fix/DEMO-1` сохранена;
- commit в этой ветке исправляет `a - b` на `a + b`;
- GitHub не вызывается, потому что demo adapter использует `finalAction: report`.

Сброс demo:

```bash
git branch -D fix/DEMO-1
git worktree prune
rm -rf .omp/runtime/engineering-loop
```

Удаляйте `fix/DEMO-1` только если проверенный учебный результат больше не нужен.

---

## Когда обновлять validator

Validator не обновляется для каждой issue.

Изменяйте его, когда меняется общий контракт качества:

- команды build/test;
- SDK или package manager;
- CI policy;
- analyzer/linter policy;
- структура проекта;
- обязательные security или integration checks.

Правильный процесс:

```text
отдельная adapter/validator ветка
        -> baseline
        -> review
        -> PR
        -> merge
        -> только затем новые issue runs
```

Maker обычной product-задачи не должен менять validator.

---

## Частые проблемы

### `Missing .omp/engineering-loop.json`

Проект ещё не подключён:

```text
/skill:engineering-loop-bootstrap
```

После bootstrap сначала проведите adapter через review/merge.

### `Repository must be a clean Git worktree`

Bootstrap не пишет в dirty checkout. Используйте отдельную ветку/worktree и сначала сохраните существующие изменения.

### `Ambiguous project type`

В репозитории найдено несколько marker-файлов. Укажите тип явно:

```bash
.../loop-bootstrap.mjs --repo . --type node
```

Explicit type должен реально присутствовать среди обнаруженных типов.

### `Refusing to overwrite generated file`

Файл уже существует и отличается от шаблона.

1. Выполните `--dry-run`.
2. Прочитайте существующий файл.
3. Решите, какой вариант правильный.
4. Только затем используйте `--force`.
5. Сохраните backup до завершения review.

### Baseline вернул FAIL

Проверьте JSON output bootstrap-а:

- `baseline.prepare`;
- `baseline.validate`;
- `baseline.worktreeStatus`;
- `setupError`;
- `cleanupError`.

Не запускайте product issue, пока adapter baseline не соответствует принятой policy.

### Candidate branch уже существует

Это может быть результат предыдущего PASS, FAIL или interruption.

```bash
git worktree list
git branch --list 'agent/*'
```

Не удаляйте ветку вслепую. Сначала найдите соответствующий runtime token и проверьте `state.json`.

### Checker сообщил FAIL

Источник деталей:

```text
.omp/runtime/engineering-loop/<token>/evidence.json
```

Исправление выполняется Maker-ом в новом или явно продолженном цикле. Checker не должен редактировать файлы.

### PASS есть, но PR не создан

Для `finalAction: pull-request` это ошибка или незавершённая публикация. Проверьте `state.json`, вывод `finalize`, `gh auth status`, push-права, remote и `pullRequest.baseBranch`. Повторный `finalize` безопасно переиспользует уже опубликованную ветку или подходящий открытый PR.

Для `finalAction: report` отсутствие PR ожидаемо: этот режим предназначен для offline/demo.

---

## Проверка самого пакета

```bash
node --check engineering-loop/skills/engineering-loop/bin/loopctl.mjs
node --check engineering-loop/skills/engineering-loop-bootstrap/bin/loop-bootstrap.mjs
node --check engineering-loop/tools/loop-validate.js
bash -n engineering-loop/scripts/install.sh
node --test \
  engineering-loop/tests/loopctl.test.mjs \
  engineering-loop/tests/loop-bootstrap.test.mjs
```

Проверка demo-приложения:

```bash
cd demo-app
npm run build
```

Исходный `npm test -- --run` в `demo-app` намеренно падает до выполнения demo.

## Короткий checklist

### Новый проект

- [ ] Общий пакет установлен.
- [ ] Создан чистый bootstrap worktree.
- [ ] Запущен `/skill:engineering-loop-bootstrap`.
- [ ] Проверены config, AGENTS, prepare и validate.
- [ ] Baseline соответствует policy.
- [ ] Adapter прошёл отдельный PR и merged.

### Новая задача

- [ ] Workspace создан от актуальной основной ветки.
- [ ] Task JSON не содержит секретов.
- [ ] Acceptance criteria конкретны.
- [ ] `allowedPaths` ограничивает область изменения.
- [ ] Maker создал candidate commit.
- [ ] Checker вернул verbatim validator output.
- [ ] Finalize подтвердил тот же SHA и создал или переиспользовал PR.
- [ ] PR head/base metadata совпадают с проверенным run.
- [ ] Человек просмотрел PR и отдельно решил вопрос merge.

## Структура этого репозитория

```text
engineering-loop/
  VERSION
  agents/
    loop-maker.md
    loop-checker.md
  schemas/
    engineering-loop.schema.json
    task.schema.json
  scripts/
    install.sh
  skills/
    engineering-loop/
      SKILL.md
      bin/loopctl.mjs
    engineering-loop-bootstrap/
      SKILL.md
      bin/loop-bootstrap.mjs
  tests/
    loopctl.test.mjs
    loop-bootstrap.test.mjs
  tools/
    loop-validate.js

.omp/
  AGENTS.md
  engineering-loop.json

scripts/
  loop-demo.sh
  loop-prepare.sh
  loop-validate.sh

fixtures/
  demo-issues.json

demo-app/
  src/
  tests/
```
