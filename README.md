# Meteo Data

Sistema de coleta, armazenamento e visualização de dados meteorológicos, executado em **Cloudflare Workers**, agendado por **Cron Triggers** e persistido em **Cloudflare D1**.

A coleta ocorre a cada cinco minutos. As fontes e localidades são declaradas em configuração JSON; o pipeline comum executa as requisições, extrai e normaliza os campos, valida as observações e grava o histórico.

## Arquitetura resumida

```text
src/config/weather-sources.json
        |
        v
Cloudflare Cron / acionamento manual protegido
        |
        v
Coletor -> APIs meteorológicas -> extração/validação/normalização
        |
        +--> weather_observations (histórico bruto)
        +--> latest_weather_observations (última leitura por estação)
        +--> weather_observations_hourly / daily (rollups)
        +--> collector_runs / collector_requests (telemetria)
        |
        v
Worker API -> Dashboard React + Vite
        |
        +--> Indicadores
        +--> Dados Atuais
        +--> Visualizações históricas e exportação CSV
        +--> Notificações Web Push
```

## Funcionalidades

### Coleta e armazenamento
- Cron a cada cinco minutos e acionamento manual protegido por segredo.
- Fontes e localidades configuráveis em `src/config/weather-sources.json`.
- Extração por caminhos JSON, conversão de unidades e validação do modelo meteorológico canônico.
- Isolamento de falhas por combinação fonte/local, concorrência limitada e timeout por requisição.
- Histórico bruto idempotente, projeção de última leitura e agregações horárias/diárias.
- Registro de execuções e resultados individuais das requisições.

### Dashboard

A navegação possui três áreas:

- **Indicadores:** saúde das fontes/estações, disponibilidade horária desde a inclusão de cada estação, picos e perfis de radiação solar/UV e correlações exploratórias.
- **Dados Atuais:** notificações, filtros compartilhados de fontes/estações, resumo estatístico geral e cards individuais.
- **Visualizações:** séries históricas, intervalo relativo ou personalizado, previsão separada e exportação CSV.

#### Dados Atuais

A tela segue esta ordem: **Notificações → Fontes e estações → Dados compartilhados → Dados das estações**.

- Os cards individuais mostram somente a última observação persistida de cada estação/fonte. Fontes diferentes permanecem independentes e campos ausentes não são preenchidos com dados antigos ou de outro provedor.
- **Dados compartilhados** combina todas as leituras visíveis das fontes e estações selecionadas em um único resumo geral. Exibe média, mínima, máxima e quantidade de leituras por variável; valores ausentes são ignorados e variáveis com menos de duas leituras válidas são omitidas.
- Os filtros são aplicados antes da agregação. Alterar a seleção de fonte ou estação recalcula o resumo no navegador, sem consulta histórica ou nova chamada específica à API.
- Nos cards individuais, a comparação percentual de cada estação usa a média das estações selecionadas **da mesma fonte**. Essa comparação é independente do resumo global. Direção do vento não é comparada por ser uma grandeza circular.

O idioma pode ser selecionado entre Português (Brasil), English e Español. Os horários são apresentados no fuso `America/Sao_Paulo`.

### Notificações
- Web Push anônimo, sem cadastro de conta.
- Alertas de condições relevantes da previsão horária do Open-Meteo.
- Alertas de indisponibilidade persistente de fontes/estações e notificações de recuperação.
- Deduplicação persistida no D1 e remoção automática de inscrições expiradas.

## Estrutura do repositório

```text
src/
  worker.ts              Worker, rotas e agendamento
  config/                Configuração e validação das fontes
  collector/             Requisição, extração, normalização e coleta
  db/                    Persistência, leituras atuais e rollups
  dashboard/             API, agregações e indicadores
  forecast/              Previsão Open-Meteo
  push/                  Inscrições, envio e regras de alertas
dashboard/
  src/                   Aplicação React, componentes, i18n e gráficos
  public/                Assets estáticos e Service Worker
migrations/              Histórico versionado do schema D1
tests/                   Testes unitários e de integração
docs/                    Guias operacionais e documentação técnica
```

## Desenvolvimento

Requisitos: Node.js compatível com a versão usada na CI e npm.

```bash
npm ci
npm --prefix dashboard ci
npm run dev
```

Comandos principais:

| Comando | Finalidade |
| --- | --- |
| `npm run dev` | Executar Worker local com Wrangler |
| `npm run build` | Validar/build do Worker |
| `npm run typecheck` | Verificação TypeScript |
| `npm test` | Executar testes do Worker |
| `npm --prefix dashboard run dev` | Executar dashboard em desenvolvimento |
| `npm --prefix dashboard run build` | Build e verificação do dashboard |
| `npm --prefix dashboard test` | Testes do dashboard |
| `npm run migrate:local` | Aplicar migrations no D1 local |
| `npm run migrate:remote` | Aplicar migrations no D1 remoto |

## Documentação

- [Guia completo do repositório](docs/REPOSITORY-GUIDE.md) — arquitetura, fluxos, API, dashboard, alertas, testes e limitações.
- [Execução local](docs/RUNNING-LOCALLY.md)
- [Configuração de secrets](docs/SECRETS.md)
- [Migrations D1](docs/MIGRATIONS.md)
- [Notificações Web Push](docs/PUSH-NOTIFICATIONS.md)
- [Adicionar uma API/fonte](docs/ADDING-AN-API.md)
- [Adicionar uma localidade](docs/ADDING-A-LOCATION.md)
- [Comparação de qualidade entre fontes](docs/source-comparisons.md)
- [Fontes atuais e separação dos registros](docs/source-fallback.md)
- [Rollups incrementais](docs/incremental-rollups.md)
- [Modo emergencial D1](docs/emergency-d1-mode.md)

## Implantação e configuração

O Worker e o dashboard são publicados pelo Wrangler. Configure no ambiente os secrets exigidos pelas fontes e pelo Web Push; nunca versione credenciais. Consulte [docs/SECRETS.md](docs/SECRETS.md) e [docs/MIGRATIONS.md](docs/MIGRATIONS.md) antes de implantar alterações que dependam de novas variáveis ou schema.

A fonte REDMET/DECEA ([REDEMET](https://redemet.decea.mil.br/)) é apenas uma possibilidade para integração futura; ainda depende de avaliação de acesso, cobertura e formato dos dados.
