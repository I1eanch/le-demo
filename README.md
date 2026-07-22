# Engineering Loop Demo

Небольшой учебный репозиторий для показа цикла: **Orca или пользователь выбирает задачу → OMP создаёт изолированный worktree → Maker реализует и коммитит изменение → независимый Checker подтверждает конкретный commit → OMP возвращает проверенную ветку**.

Демо работает только offline: GitHub, PR и закрытие issue не входят в обязанность общего цикла.

## Требования

- Node.js 18+
- npm
- Git с поддержкой worktree
- Oh My Pi (`omp`)

## Один раз: установить общий пакет

```bash
./engineering-loop/scripts/install.sh
```

Пакет устанавливает в `~/.omp/agent/`:

- skill `engineering-loop`;
- роли `loop-maker` и `loop-checker`;
- custom tool `loop_validate`;
- CLI `loopctl`.

Повторная установка той же версии не меняет файлы. Для обновления с резервной копией пользовательских файлов используйте `--force`.

## Запуск учебного сценария

```bash
DEMO_MODE=true ./scripts/loop-demo.sh
```

Скрипт нормализует `fixtures/demo-issues.json` в task JSON и передаёт его `/skill:engineering-loop`. Перед запуском убедитесь, что `fix/DEMO-1` не существует: успешный run намеренно сохраняет проверенную ветку.

## Что происходит

1. `loopctl init` фиксирует `HEAD` как `baseCommit`, проверяет adapter и создаёт worktree с веткой `fix/DEMO-1`.
2. `scripts/loop-prepare.sh` запускает `npm ci` только внутри worktree.
3. Maker меняет разрешённый файл, выполняет тесты и создаёт candidate commit.
4. `loopctl candidate` отклоняет грязный worktree и изменения защищённых adapter-файлов.
5. Checker имеет только `read` и `loop_validate`. Tool запускает validator, извлечённый из `baseCommit`, а не файл из worktree Maker-а.
6. `scripts/loop-validate.sh` проверяет `npm test -- --run`, `npm run build` и acceptance criterion.
7. После token-bound Checker attestation `loopctl finalize` удаляет чистый worktree и сохраняет ветку на проверенном SHA.

## Адаптер репозитория

```text
.omp/
  AGENTS.md                 правила проекта для ролей
  engineering-loop.json     версия контракта, branch prefix, prepare/validate
scripts/
  loop-prepare.sh           подготовка изолированного worktree
  loop-validate.sh          trusted PASS/FAIL validator
engineering-loop/
  skills/                   общий OMP skill и CLI
  agents/                   общие роли Maker и Checker
  tools/                    custom tool для Checker
  schemas/                  контракты adapter и task JSON
fixtures/demo-issues.json   offline входная задача
```

## Локальные проверки

```bash
node --test engineering-loop/tests/loopctl.test.mjs
cd demo-app && npm test -- --run
cd demo-app && npm run build
```

До цикла последний `npm test` **должен падать**: в `calculator.ts` намеренно сохранена ошибка. После успешного candidate run тесты проходят внутри worktree, а `main` остаётся учебной исходной точкой.

## Сброс после демонстрации

```bash
git branch -D fix/DEMO-1
git worktree prune
rm -rf .omp/runtime/engineering-loop
```

Удаляйте branch только если сохранённый проверенный результат больше не нужен.
