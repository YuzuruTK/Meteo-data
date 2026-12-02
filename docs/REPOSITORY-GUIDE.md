# Guia completo do repositório — Meteo Data

> Documentação funcional e técnica do repositório: arquitetura, fluxos de execução, funcionalidades, persistência, rotas, configuração, testes e limitações conhecidas.
>
> **Base analisada:** branch **feat/current-readings-notification-ui**, commit **2f502edef348fcc27604daf6f6f33fa1c2d39020**. Este guia descreve o código existente nesse snapshot; alterações posteriores podem modificar o comportamento.

## 1. Visão geral

O Meteo Data é um sistema de coleta, armazenamento e visualização de observações meteorológicas. A aplicação roda em **Cloudflare Workers**, usa **Cron Triggers** para coleta periódica e **Cloudflare D1** como banco SQLite. O mesmo Worker entrega a API HTTP e os arquivos estáticos do dashboard React.

O coletor é orientado por configuração: cada fonte meteorológica e cada local monitorado são descritos em JSON. O código comum monta requisições, interpreta respostas, converte unidades, valida observações e persiste os dados em um modelo canônico. A inclusão de uma fonte compatível normalmente exige configuração e testes, não uma ramificação específica no núcleo do coletor.

O repositório também contém:
- Histórico bruto de observações, além de tabelas derivadas para leituras atuais, agregações horárias e indicadores diários.
- Dashboard com indicadores, dados atuais e visualizações históricas.
- Comparações de qualidade entre fontes disponíveis por API.
- Exportação de dados históricos em CSV.
- Previsão horária do Open-Meteo, separada das observações efetivamente coletadas.
- Notificações Web Push para eventos relevantes da previsão e indisponibilidade persistente de fontes/estações.
- Ferramentas para execução local, cópia isolada de dados de exemplo, migrations e CI.

### 1.1 Tecnologias principais

| Camada | Tecnologia |
| --- | --- |
| Execução backend | Cloudflare Workers |
| Agendamento | Cloudflare Cron Triggers, a cada 5 minutos |
| Banco | Cloudflare D1 (SQLite) |
| Frontend | React 18 + TypeScript |
| Build frontend | Vite |
| Gráficos | Apache ECharts, carregado do arquivo estático dashboard/public/echarts.min.js |
| PWA e Service Worker | vite-plugin-pwa + Workbox |
| Push | Web Push com VAPID e web-push-neo |
| Testes | Vitest |
| Automação de validação | GitHub Actions |

### 1.2 Arquitetura em alto nível

~~~mermaid
flowchart TD
    CFG["weather-sources.json"] --> COL["Collector no Cloudflare Worker"]
    CRON["Cron Trigger • 5 min"] --> COL
    MAN["POST manual protegido"] --> COL
    COL --> API["APIs meteorológicas"]
    API --> NORM["Extração, validação e normalização"]
    NORM --> RAW["D1 • weather_observations"]
    NORM --> LATEST["D1 • latest_weather_observations"]
    RAW --> ROLL["Rollups horários e diários"]
    COL --> LOG["collector_runs / collector_requests"]
    RAW --> COMP["Comparações de qualidade"]
    LATEST --> DASHAPI["API do dashboard"]
    ROLL --> DASHAPI
    FC["Open-Meteo forecast"] --> FAPI["/api/forecast"]
    FAPI --> UI["Dashboard React"]
    DASHAPI --> UI
    COL --> ALERT["Avaliação de alertas"]
    FC --> ALERT
    ALERT --> PUSH["Web Push / VAPID"]
    PUSH --> SW["Service Worker do navegador"]
~~~

## 2. Fontes e locais configurados

A configuração ativa está em **src/config/weather-sources.json**. Cada entrada define identificador, estado habilitado, requisição HTTP, locais e regras de normalização.

No snapshot documentado, existem duas fontes habilitadas:

| Identificador | Origem | Como identifica o local | Locais configurados |
| --- | --- | --- | --- |
| weather-com-pws | Weather.com Personal Weather Stations | Parâmetro stationId | Ijuí (IIJU2), Floresta (IIJU3), Mundstock (IIJU5), Itaí (IIJU7) |
| open-meteo-current | Modelo atual do Open-Meteo | Latitude e longitude | Ijuí, Floresta, Mundstock e Itaí, com coordenadas correspondentes às localidades monitoradas |

As duas fontes permanecem **independentes**. Mesmo quando representam a mesma localidade geográfica, suas observações são gravadas com IDs próprios e não são fundidas pelo endpoint atual de Dados Atuais.

### 2.1 O que pode ser configurado por fonte

- Método HTTP, URL, headers, parâmetros de query e corpo da requisição.
- Timeout específico (padrão do código: 10 segundos).
- Substituição de segredos e variáveis de ambiente em URL, headers, parâmetros e corpo textual.
- Injeção de um parâmetro de local (location_param) ou de vários (location_params), por exemplo latitude e longitude.
- Lista de locais, cada um com ID interno, nome, identificador externo e, opcionalmente, coordenadas.
- Caminho JSON que seleciona o objeto de observação na resposta.
- Caminhos para cada campo canônico, unidade original e interpretação do timestamp.
- Campos obrigatórios para aceitar a observação.

A validação de configuração verifica IDs duplicados, métodos HTTP aceitos, parâmetros, timeout, caminhos JSON, unidades, formato/timezone de timestamp, campos obrigatórios e identificadores de locais.

### 2.2 Modelo meteorológico canônico

O coletor transforma as respostas das fontes para os seguintes campos:

| Campo | Unidade armazenada |
| --- | --- |
| observed_at | Timestamp UTC ISO-8601 |
| temperature | °C |
| solar_radiation | W/m² |
| humidity | % |
| pressure | hPa |
| wind_speed | km/h |
| wind_direction | graus |
| wind_gust | km/h |
| precipitation_rate | mm/h |
| precipitation_total | mm |
| uv_index | índice UV |
| cloud_cover | % |
| visibility | metros |
| collected_at | Timestamp UTC ISO-8601 gerado durante a coleta |

Os campos meteorológicos secundários são anuláveis. Por padrão, somente observed_at é obrigatório; cada fonte pode definir outros requisitos. Um campo ausente ou nulo não é inventado nem substituído por uma leitura anterior.

Conversões implementadas incluem temperatura C/F/K para Celsius; radiação kW/m² para W/m²; umidade em fração para porcentagem; pressão Pa/kPa/bar/atm/inHg/mmHg para hPa; velocidade do vento m/s, mph e nós para km/h; direção em radianos para graus; precipitação em mm/min ou polegadas para mm/h e totais em cm/m/polegadas para mm; visibilidade em km/pés/milhas para metros. Unidades desconhecidas ou incompatíveis são rejeitadas.

### 2.3 Interpretação de timestamps

São aceitos timestamps ISO-8601, Unix em segundos e Unix em milissegundos. Um ISO-8601 sem offset explícito exige timezone IANA configurado. Datas inválidas, offsets inválidos e horários locais inexistentes ou ambíguos em transições de horário de verão são rejeitados em vez de serem interpretados por aproximação.

### 2.4 Limites do avaliador JSONPath

O avaliador interno é intencionalmente pequeno e sem dependência externa. Suporta propriedades por ponto, índices numéricos e propriedades entre colchetes, com ou sem aspas. Não implementa filtros, wildcards ou unions de JSONPath.

## 3. Fluxo de coleta ponta a ponta

A coleta ocorre no Cron a cada cinco minutos. Também pode ser iniciada manualmente por uma requisição protegida.

~~~mermaid
sequenceDiagram
    participant C as Cron / POST manual
    participant W as Worker
    participant CFG as Configuração
    participant API as Fonte meteorológica
    participant DB as D1
    participant A as Alertas
    participant P as Push

    C->>W: Dispara execução
    W->>CFG: Carrega e valida fontes habilitadas
    CFG-->>W: Fontes e locais
    W->>W: Cria collector_run e tarefas
    loop Cada combinação fonte/local (concorrência limitada)
        W->>API: Requisição HTTP com timeout
        API-->>W: JSON / erro HTTP
        W->>W: Seleciona objeto, extrai campos, converte unidades
        alt Observação válida
            W->>DB: Upsert de weather_locations
            W->>DB: INSERT OR IGNORE em weather_observations
            W->>DB: Atualiza latest_weather_observations
            opt Nova observação e rollups habilitados
                W->>DB: Atualiza bucket horário e linha diária
            end
            W->>DB: Registra request bem-sucedida
        else Falha da requisição ou normalização
            W->>DB: Registra request com erro
        end
    end
    W->>DB: Fecha collector_run com contadores/status
    opt Alertas habilitados e VAPID configurado
        W->>A: Avalia saúde operacional
        A->>DB: Lê/grava estado de transições
        A->>P: Envia novos alertas / recuperação
        W->>API: Busca previsão Open-Meteo
        API-->>W: Previsão horária
        W->>A: Avalia regras de previsão e deduplicação
        A->>DB: Registra evento enviado
        A->>P: Envia push pendente
    end
~~~

### 3.1 Execução e concorrência

- O Worker carrega apenas fontes com enabled igual a true.
- Cada combinação fonte/local vira uma tarefa independente.
- A concorrência padrão é 3; uma falha em uma estação não cancela as demais.
- Cada requisição possui timeout configurável, com padrão de 10 segundos e cancelamento via AbortController.
- O resultado global da execução é success, partial ou failed, conforme a quantidade de requisições bem-sucedidas e malsucedidas.
- As requisições são registradas individualmente, incluindo status HTTP, tempo de resposta e erro. O sistema não grava os segredos interpolados nos logs.
- O texto de erro HTTP usado no log é limitado aos primeiros 300 caracteres do corpo recebido.

### 3.2 Persistência e idempotência

A sequência de gravação é:
1. Atualizar ou criar os metadados da localidade em weather_locations.
2. Inserir a observação normalizada em weather_observations.
3. Atualizar a projeção de última observação em latest_weather_observations.
4. Quando a linha bruta realmente for nova, atualizar as projeções horária e diária, se os rollups não estiverem desabilitados.
5. Registrar o resultado da tentativa e fechar o registro da execução.

A chave lógica única de uma observação é fonte + local + horário observado. A inserção usa INSERT OR IGNORE, protegendo contra duplicatas em reexecuções.

A tabela de última observação possui uma proteção temporal: uma resposta atrasada não substitui uma leitura mais nova. O update é aceito somente quando o timestamp recebido é igual ou posterior ao timestamp já armazenado.

A atualização do estado mais recente e dos rollups é de melhor esforço: uma falha nessas projeções é registrada no log, mas não transforma automaticamente uma coleta de API válida em falha. O ciclo seguinte e a rotina de reparo podem corrigir rollups perdidos.

### 3.3 Manutenção automática de rollups

- Cada observação realmente inserida recalcula somente o bucket horário e a linha diária afetados.
- Os buckets são derivados novamente da tabela bruta; não são incrementados cegamente. Isso mantém idempotência e corrige chegadas fora de ordem.
- Uma rotina de reparo de duas horas é permitida uma vez por hora, na execução do cron cujo minuto UTC é 00.
- O reparo tenta corrigir buckets recentes que podem ter sido perdidos por uma falha best-effort.
- O rollup horário é mantido por 180 dias. Depois que a informação diária é consolidada, buckets horários antigos podem ser apagados.
- As observações brutas e os rollups diários não são removidos pela política de retenção horária.
- Para observações atrasadas cujo bucket horário já expirou, a linha diária é reconstruída a partir dos dados brutos.

DISABLE_ROLLUPS=true desativa tanto as atualizações incrementais quanto o reparo.

## 4. Modelo de dados do D1

O banco é versionado por SQL em **migrations/**. A tabela bruta é a fonte de verdade; as demais tabelas são metadados operacionais ou modelos de leitura derivados.

| Tabela | Finalidade |
| --- | --- |
| weather_locations | Uma linha por local configurado dentro de uma fonte; guarda ID externo, nome e coordenadas. |
| weather_observations | Histórico bruto normalizado; campos secundários podem ser nulos; chave única lógica por fonte/local/timestamp. |
| latest_weather_observations | Uma linha por local com a observação mais recente e os campos atuais usados pelo dashboard e alertas. |
| weather_observations_hourly | Rollup horário por local, com médias, mínimos/máximos, contagem, acumulados e estatísticas auxiliares. |
| weather_observations_daily | Rollup diário por local; serve indicadores e preserva estatísticas de longo prazo. |
| collector_runs | Cabeçalho de cada execução do coletor, status e contadores agregados. |
| collector_requests | Resultado e diagnóstico de cada chamada fonte/local. |
| push_subscriptions | Inscrições anônimas de navegador para Web Push. |
| operational_alert_state | Falhas consecutivas e estado offline/recuperado de fontes e estações. |
| weather_forecast_alert_state | Último evento registrado por categoria de alerta de previsão; deduplicação. |
| dashboard_metrics_cache | Resposta serializada de indicadores com expiração. |
| weather_alert_state | Estado de chuva por estação, pertencente ao fluxo legado de alerta de início de chuva. |
| dashboard_summary | Modelo de resumo da migração antiga; o endpoint atual de Dados Atuais não consulta esta tabela. |

### 4.1 Observações brutas

A tabela weather_observations guarda todas as observações normalizadas e mantém o histórico. A constraint única em (source_id, location_id, observed_at) impede que uma repetição da mesma leitura crie outra linha. Índices auxiliam pesquisas por local e timestamp, fonte/local/timestamp e momento de coleta.

### 4.2 Último estado por estação

latest_weather_observations mantém exatamente uma linha por local configurado. Ela evita consultas repetidas de máximo timestamp sobre todo o histórico quando o dashboard precisa montar os cards atuais ou quando o sistema verifica a saúde das estações.

A lista de estações parte de weather_locations, então locais configurados continuam aparecendo mesmo antes da primeira coleta bem-sucedida.

### 4.3 Agregações horárias e diárias

O rollup horário contém estatísticas por variável e bucket UTC, inclusive médias, faixas mín/máx, número de observações, soma da precipitação acumulada e estatísticas auxiliares para análise pareada.

O rollup diário é derivado das horas com média ponderada pela quantidade de observações. Para dias fora da retenção horária, pode ser derivado diretamente da tabela bruta.

O modelo diário também mantém:
- Número de horas com pelo menos uma observação.
- Máximos diários de radiação solar e índice UV.
- Contagens, somas, somas dos quadrados e produtos cruzados para correlações pareadas.
- Perfis de radiação solar e UV por hora local de America/Sao_Paulo.

### 4.4 Nota sobre direção do vento

A média de direção do vento nos rollups horários atuais é uma média aritmética simples. Como direção é circular, isso pode gerar resultado incorreto perto da passagem 0°/360° (por exemplo, média aritmética de 359° e 1° produz 180°). O código registra essa limitação deliberadamente. A interpolação de direção na série de cinco minutos usa interpolação angular circular, mas isso não corrige médias históricas já persistidas.

## 5. API HTTP do Worker

A API é roteada no Worker e retorna JSON. As rotas padrão do dashboard aplicam Cache-Control: no-store. A política de CORS permite as origens localhost e o host de produção configurado no código.

| Método e rota | Função | Observações |
| --- | --- | --- |
| GET /api/stations | Lista fontes/estações configuradas, último timestamp e estado de atraso. | Usa latest_weather_observations; o limite de atraso padrão é 15 min. |
| GET /api/summary | Retorna { summaries }, com o último registro persistido de cada fonte/estação. | Não combina provedores; cada fonte mantém seu próprio registro. |
| GET /api/observations/aggregate | Retorna observações/agregações para gráficos. | Suporta período relativo ou start/end, filtro de local e granularidade 5m ou 1h; máximo 30 dias. |
| GET /api/observations/precipitation | Retorna amostras brutas de precipitação acumulada. | Dados são usados para derivar acumulado; o endpoint não retorna amostras em janelas acima de 48 h. |
| GET /api/indicators | Retorna agregados diários para a tela Indicadores. | Últimos 30 dias UTC completos; cache D1 de 15 min. |
| GET /api/quality/comparisons | Compara observações recentes de fontes que representam as mesmas coordenadas. | Endpoint disponível no backend; não é apresentado como tela própria na navegação atual. |
| GET /api/forecast | Obtém previsão horária do Open-Meteo. | Separada das observações; possui cache na Cloudflare. |
| GET /api/push/public-key | Disponibiliza a chave pública VAPID para o navegador. | Erro 500 se a chave não estiver configurada ou for inválida. |
| POST /api/push-subscribe | Registra uma inscrição Web Push. | Requer endpoint e chaves p256dh/auth; inserção idempotente. |
| POST /api/push-unsubscribe | Remove uma inscrição pelo endpoint. | Remoção por navegador/perfil. |
| POST /api/push/test | Envia push de teste a todas as inscrições. | Protegido por x-collector-trigger. |
| POST / | Dispara coleta manual e avaliação de alertas. | Protegido por x-collector-trigger. |

### 5.1 Validação do intervalo de agregação

As rotas de agregação e precipitação aceitam horas relativas ou um par de timestamps start e end. Para intervalo explícito, os dois valores devem ser válidos, o final deve ser posterior ao início e a duração não pode superar 30 dias. Granularidade 5m consulta observações brutas e as alinha à grade; a granularidade 1h lê a tabela de rollup.

### 5.2 Endpoint de comparações entre fontes

GET /api/quality/comparisons procura pares de fontes que compartilham coordenadas e observações recentes. Considera registros dos últimos 30 minutos e só compara leituras cuja diferença entre timestamps observados seja de até 15 minutos.

As diferenças são avaliadas contra limites por variável:
- Temperatura: 2 °C.
- Radiação solar: 100 W/m².
- Umidade: 10 pontos percentuais.
- Pressão: 5 hPa.
- Velocidade do vento: 10 km/h.
- Direção do vento: 30°.
- Rajada: 15 km/h.
- Nebulosidade: 20 pontos percentuais.
- Visibilidade: 5.000 m.
- UV: 2 unidades.

O resultado pode ser within_threshold, divergence ou not_comparable. Direção do vento não é comparável quando a velocidade está ausente ou abaixo de 3 km/h em qualquer fonte. Precipitação total e taxa de precipitação estão excluídas dessa comparação. A diferença de direção é angular e considera o caminho circular mínimo.

### 5.3 Modo emergencial de leitura

Com READ_ONLY_EMERGENCY=true, endpoints de leitura mais custosos — estações, agregados, amostras de precipitação, comparações de qualidade e indicadores — respondem HTTP 503 com informação de manutenção sem acessar D1. /api/summary permanece disponível para preservar a consulta mais leve de estado atual.

## 6. Dashboard

O dashboard é servido pelo binding de assets do Worker, configurado para publicar **dashboard/dist**. A interface React é dividida em três áreas na navegação lateral: **Indicadores**, **Dados Atuais** e **Visualizações**.

### 6.1 Idiomas

Existem três catálogos: Português (Brasil), English e Español. O idioma inicial é escolhido pelo valor salvo no navegador ou pelo idioma preferido do browser, com Português (Brasil) como padrão. A escolha fica em localStorage na chave meteo-data-locale.

A camada i18n observa alterações no DOM para traduzir também textos inseridos dinamicamente. Horários apresentados pelo dashboard usam America/Sao_Paulo e formatação regional.

### 6.2 Indicadores

A tela busca GET /api/indicators. O navegador atualiza a consulta a cada 15 minutos enquanto a página está visível e também ao retornar para a aba. O servidor consulta 30 dias UTC completos na tabela diária e armazena o payload em dashboard_metrics_cache por 15 minutos.

Funcionalidades apresentadas:
- Quantidade de fontes e estações monitoradas.
- Estado operacional das fontes e estações.
- Disponibilidade média e por estação nos últimos 30 dias.
- Picos de radiação solar e índice UV.
- Perfil horário médio de radiação solar e UV, agrupado pela hora local.
- Médias por período do dia: madrugada (00–06), manhã (06–12), tarde (12–18) e noite (18–24).
- Horário de pico médio de radiação solar e UV.
- Correlação de Pearson entre radiação solar e UV, radiação solar e temperatura, e radiação solar e umidade.

**Definição de saúde atual:**
- Online: última observação com até 15 minutos.
- Delayed/Atrasada: mais de 15 e até 60 minutos.
- Offline: mais de 60 minutos, timestamp inválido ou inexistente.

**Disponibilidade histórica:** soma das horas com pelo menos uma observação dividida por 720 (24 × 30 horas). É uma métrica de cobertura horária, não uma medição minuto a minuto de uptime; uma hora com uma observação conta como hora disponível.

**Disponibilidade de fonte:** média aritmética não ponderada da disponibilidade das estações da fonte. O estado da fonte é Online quando todas as estações estão Online; Delayed quando há ao menos uma Online ou Delayed, mas nem todas estão Online; Offline quando nenhuma está Online ou Delayed.

**Correlação:** utiliza estatísticas suficientes de pares de observações originais, agregadas e recombinadas, e não calcula Pearson sobre médias diárias. Exige pelo menos três pares e variância suficiente. Correlação indica associação linear, não causalidade.

### 6.3 Dados Atuais

A área de Dados Atuais exibe, nesta ordem:
1. Configuração de Notificações.
2. Seletor compartilhado de fontes e estações.
3. Dados compartilhados (resumo estatístico geral).
4. Dados das estações (cards individuais).

A seção **Dados compartilhados** agrega as leituras atuais visíveis de todas as fontes selecionadas em um único conjunto, sem separar os resultados por provedor. Para cada variável, apresenta média, mínima, máxima e quantidade de leituras consideradas. O cálculo é feito no navegador sobre os resumos atuais recebidos da API; não consulta histórico nem grava valores consolidados no D1. Os filtros de fonte e estação são aplicados antes do cálculo, portanto qualquer alteração na seleção recalcula as estatísticas com os valores restantes. Valores ausentes ou não numéricos são ignorados e uma variável só é exibida quando há pelo menos duas leituras válidas.

Cada card da seção **Dados das estações** corresponde a uma estação dentro de uma fonte. O card mostra exclusivamente os valores da última observação persistida daquela combinação. Fontes diferentes continuam independentes nos cards; valores nulos não são preenchidos por medições anteriores.

Métricas apresentadas quando disponíveis:
- Temperatura.
- Umidade.
- Pressão atmosférica.
- Radiação solar.
- Velocidade do vento.
- Rajada de vento.
- Direção do vento.
- Taxa de precipitação.
- Precipitação acumulada.
- Índice UV.

Nebulosidade e visibilidade não são exibidas nos cards atuais.

**Comparação percentual nos cards:** para cada métrica, é calculada a média aritmética dos valores efetivamente visíveis entre as estações selecionadas da mesma fonte. Cada estação mostra seu desvio percentual em relação a essa média. Valores ausentes são excluídos, a comparação exige ao menos duas leituras válidas e o percentual não é exibido quando a média é zero. Direção do vento não é promediada por ser circular. A apresentação usa verde para valores positivos/acima da média, vermelho para negativos/abaixo e estilo neutro para igualdade.

> Esse cálculo é desvio percentual em relação à média aritmética. Não é desvio padrão estatístico (standard deviation). Essa comparação por fonte é independente da seção Dados compartilhados, que combina todas as fontes selecionadas.

O horário da observação é mostrado uma vez quando todas as observações visíveis compartilham o mesmo timestamp; caso contrário, é exibido em cada card. Estados visuais de estação incluem Offline e No data. A lista de estações considera atraso após 15 minutos; por isso o rótulo Offline dos cards pode aparecer antes do estado Offline da tela Indicadores, que só ocorre após 60 minutos.

A consulta de estações e resumos atuais é atualizada a cada cinco minutos enquanto o dashboard está visível e imediatamente quando o usuário retorna à página. A seção Dados compartilhados é recalculada localmente a partir desses resumos e dos filtros ativos; não dispara uma consulta adicional.

### 6.4 Seletor de fontes e estações

O mesmo estado de seleção é compartilhado entre Dados Atuais e Visualizações:
- Ativar/desativar uma fonte inclui ou remove todos os seus cards e séries.
- Selecionar/desmarcar estações afeta individualmente os cards e as séries.
- Existem ações para selecionar/remover todas as fontes e todas as estações.
- Os filtros sobre dados históricos já carregados são aplicados no navegador; alternar uma estação ou fonte não dispara uma nova consulta histórica.

A consulta histórica carrega o conjunto completo de estações para o período escolhido. Uma nova consulta ocorre ao carregar a área ou quando o intervalo muda, e não a cada clique nos filtros de fonte/estação.

### 6.5 Visualizações e intervalo de análise

A área de Visualizações possui um cartão destacado de **Intervalo de análise** no topo, acima do seletor de fontes e estações. Ele informa o período aplicado e permite selecionar:
- Últimas 24 horas.
- Últimas 48 horas.
- Últimos 7 dias.
- Últimos 30 dias.
- Intervalo personalizado por data inicial e final.

As datas personalizadas são interpretadas no fuso America/Sao_Paulo; a data final inclui o dia selecionado. O limite máximo da consulta é 30 dias. As séries principais são alinhadas a uma grade de cinco minutos.

Gráficos disponíveis:
- Temperatura média, com faixa visual de mínima/máxima.
- Radiação solar.
- Umidade.
- Pressão atmosférica.
- Taxa de precipitação.
- Índice UV.
- Velocidade do vento e rajadas (rajadas em linha tracejada).
- Rosa dos ventos, com 16 setores direcionais e quatro faixas de velocidade: 0–5, 5–20, 20–40 e 40+ km/h.

Cada estação mantém uma cor consistente entre os gráficos e a legenda. Dados ausentes criam interrupções na linha, não são conectados artificialmente. Os gráficos incluem tooltip e controles de zoom/restauração.

### 6.6 Previsão nos gráficos

A previsão do Open-Meteo é desenhada como série separada e tracejada, somente nos gráficos com sobreposição implementada (temperatura, umidade, pressão, precipitação e velocidade do vento). A série de previsão não é misturada ao histórico observado. Os pontos futuros são acrescentados após o último horário observado.

O endpoint de previsão busca até dois dias de previsões horárias para as coordenadas fixas da estação principal de Ijuí. A resposta é armazenada no Cloudflare Cache API por até 30 minutos; o endpoint também define cache HTTP de 10 minutos. A previsão não é persistida no D1.

A previsão é opcional para a interface: se a API falhar, o dashboard continua mostrando as observações sem overlay de previsão.

### 6.7 Eixo comum e interpolação de cinco minutos

Para alinhar fontes com cadências diferentes:
- Observações Weather.com são associadas ao ponto de cinco minutos mais próximo, desde que estejam dentro de uma tolerância de 2,5 minutos.
- Open-Meteo pode ser interpolado somente entre duas observações reais que envolvam o ponto e estejam separadas por, no máximo, 20 minutos.
- Não há extrapolação antes da primeira observação ou depois da última.
- Campos meteorológicos contínuos permitidos são interpolados linearmente.
- Direção do vento usa interpolação angular circular.
- Taxa/total de precipitação e rajadas não são interpolados.
- Pontos interpolados são identificados no tooltip.
- A rosa dos ventos usa somente observações reais, sem pontos interpolados.

A grade de tempo inclui buckets vazios para que uma interrupção completa de coleta também apareça como uma lacuna visual.

### 6.8 Exportação CSV

O painel de exportação permite escolher fontes, estações, data inicial/final e campos. O arquivo:
- É CSV UTF-8 com BOM e separador ponto e vírgula.
- Usa intervalos de cinco minutos.
- Inclui fonte, identificação da fonte, estação, ID da estação, timestamp UTC, quantidade de observações e flag de interpolação.
- Inclui somente as métricas selecionadas pelo usuário.
- Respeita limite máximo de 30 dias e exige pelo menos uma estação e um campo.

Os campos disponíveis incluem médias/mínimos/máximos de temperatura, radiação e umidade; pressão; velocidade/direção/rajada; taxa e total de precipitação; UV médio e máximo.

## 7. Notificações Web Push

As notificações são anônimas: não existe conta de usuário. Cada navegador/perfil registra a própria inscrição Web Push, identificada pelo endpoint do provedor de push.

### 7.1 Fluxo de inscrição

~~~mermaid
sequenceDiagram
    participant UI as Dashboard
    participant SW as Service Worker
    participant API as Worker API
    participant DB as D1
    UI->>UI: Verifica suporte e permissão
    UI->>SW: Registra /sw.js
    UI->>API: GET /api/push/public-key
    API-->>UI: Chave pública VAPID
    UI->>UI: Solicita permissão ao navegador
    UI->>SW: pushManager.subscribe()
    SW-->>UI: Endpoint e chaves
    UI->>API: POST /api/push-subscribe
    API->>DB: INSERT OR IGNORE push_subscriptions
    DB-->>API: OK
    API-->>UI: Inscrição armazenada
~~~

A interface informa se o navegador oferece suporte, se a permissão está permitida/bloqueada/não solicitada e se o navegador está inscrito. O usuário pode ativar e desativar alertas a qualquer momento.

Ao cancelar, o frontend solicita a remoção do endpoint no backend e, em seguida, cancela a inscrição local. A remoção remota é best effort para que falhas de rede não impeçam o cancelamento local.

### 7.2 Entrega e limpeza

O backend envia notificações em lotes de até 50 inscrições concorrentes, com TTL de uma hora. Respostas HTTP 404 e 410 removem automaticamente inscrições expiradas ou inexistentes. Outros erros são contabilizados e registrados no resultado da entrega.

A chave pública é disponibilizada ao navegador; a chave privada e o subject VAPID permanecem nas variáveis/secrets do Worker. Sem as duas chaves VAPID (pública e privada), o processamento de alertas é ignorado.

O Service Worker usa Workbox para precache dos assets. Ao receber um push, exibe uma notificação do sistema; ao clicar, fecha a notificação e foca uma janela do dashboard ou abre uma nova.

### 7.3 Alertas operacionais ativos

Depois de cada coleta, o Worker verifica o resultado das requisições:
- Uma tentativa é considerada não saudável quando a requisição falha ou quando não há uma nova observação inserida (stored=false). Como uma resposta duplicada também retorna stored=false, repetições do mesmo timestamp podem incrementar o contador de falhas mesmo com HTTP bem-sucedido; este é o critério atualmente implementado.
- Três tentativas consecutivas não saudáveis de ciclos de cinco minutos (aproximadamente 15 minutos) caracterizam transição para offline.
- Uma falha total de uma fonte gera um alerta no nível da fonte, evitando uma notificação repetida por cada estação pertencente a ela.
- Se apenas uma estação falha e as demais da fonte continuam saudáveis, o alerta pode ser individual da estação.
- Quando a fonte ou estação volta a responder, uma notificação de recuperação é enviada uma única vez.
- O estado é persistido em operational_alert_state, evitando repetição a cada cron.

### 7.4 Alertas ativos da previsão

O Worker consulta previsão do Open-Meteo depois da coleta e avalia o horizonte configurado. Os valores padrão no arquivo Wrangler são:

| Evento | Regra padrão |
| --- | --- |
| Temperatura baixa | Mínima prevista ≤ 5 °C |
| Variação de temperatura | Amplitude prevista ≥ 10 °C |
| Mudança rápida de temperatura | Variação de pelo menos 5 °C entre horas consecutivas, quando não foi identificada a amplitude maior acima |
| Chuva prevista | Precipitação horária > 0 e probabilidade ≥ 60% |
| Mudança no horário de início da chuva | Realerta se o horário estimado mudar pelo menos 60 minutos |
| Vento forte | ≥ 50 km/h |
| Rajada forte | ≥ 70 km/h |
| UV muito alto | ≥ 8 |
| Precipitação horária intensa | ≥ 10 mm |

O horizonte padrão é de 24 horas. Cada categoria de alerta mantém chave de evento e fingerprint em weather_forecast_alert_state; um evento já notificado não é repetido continuamente. Quando há vários tipos de alerta pendentes, o Worker envia uma notificação agregada.

Os limiares podem ser configurados pelas variáveis FORECAST_* do Wrangler/ambiente.

### 7.5 Fluxo legado de início de chuva

Há código para detectar transição de estação seca para chuvosa em src/push/rain.ts e para enviar o alerta em src/push/alerts.ts. O helper buildPushSendOptions, no mesmo módulo alerts.ts, é utilizado pelo fluxo ativo para montar as opções VAPID; o que está fora do fluxo atual é a execução de runRainAlerts. O limiar é 0,1 mm/h, com mensagens classificadas como chuva leve, moderada ou forte. A tabela weather_alert_state mantém o estado por estação.

**Esse fluxo não é invocado pelo Worker atual.** O processamento ativo executado após a coleta chama alertas operacionais e alertas de previsão; não chama runRainAlerts. Portanto, o código legado de início de chuva não deve ser interpretado como uma notificação ativa no snapshot documentado.

### 7.6 Controles para notificações

- DISABLE_ALERTS=true: ignora o processamento de alertas após a coleta.
- VAPID público/privado ausente: não executa a entrega de alertas.
- POST /api/push/test: envia uma notificação de teste para as inscrições existentes, protegido pelo segredo do coletor.

## 8. Comparação de períodos: módulo existente não conectado

O repositório contém **dashboard/src/PeriodComparison.tsx** e **dashboard/src/metrics.ts**, além de testes para essas regras. No snapshot documentado, **PeriodComparison não está importado nem renderizado por App.tsx**, portanto não aparece como uma tela funcional na navegação atual.

A implementação presente no código calcula estatísticas por estação para um período e compara cada estação com a média das demais estações selecionadas da mesma fonte. Há métricas primárias e secundárias, faixas de mínimo/máximo, cobertura de dados e indicação visual de diferença positiva/negativa/neutra.

Regras da implementação:
- A média do período é ponderada pela quantidade de observações em cada hora.
- A cobertura suficiente exige que pelo menos 50% das horas esperadas tenham dados para a métrica.
- Valores sem dados são excluídos da referência; não são transformados em zero.
- Temperatura, umidade, UV e vento são comparados por diferença absoluta.
- Radiação solar e precipitação podem usar diferença percentual quando a referência não é zero.
- Temperatura não é interpretada como percentual, pois a escala Celsius não possui zero absoluto.
- Precipitação acumulada é derivada de leituras cumulativas; queda no contador é tratada como reset do pluviômetro. Um intervalo superior a 30 minutos torna o acumulado indisponível.
- A comparação só aparece quando há pelo menos duas estações selecionadas.

Esse módulo deve ser integrado explicitamente à navegação antes de ser tratado como parte da interface ativa.

## 9. Recursos presentes no código, mas não conectados ao fluxo atual

Para evitar confusão entre arquivo existente e funcionalidade efetivamente utilizada:

| Recurso | Situação no snapshot |
| --- | --- |
| src/db/effective-current.ts | Implementa uma política antiga de escolha de valor efetivo entre fontes, mas não é importado pelo fluxo ativo. Manter apenas se houver interesse em preservar essa implementação histórica; sua remoção deve incluir tipos e testes associados. |
| dashboard/src/PeriodComparison.tsx e dashboard/src/metrics.ts | Implementam comparação histórica por estação, mas não são montados/importados por App.tsx. Não confundir com a comparação percentual atual dos cards, que possui implementação própria. |
| src/push/rain.ts e src/push/alerts.ts | Implementam transição seca→chuva, mas runRainAlerts não é chamado pelo Worker atual. |
| weather_alert_state | Tabela do fluxo legado de início de chuva; não é usada pelo caminho ativo de alertas operacionais/de previsão. |
| dashboard_summary | Tabela criada por migration antiga; o resumo atual é lido de latest_weather_observations. Não remover retroativamente de migrations aplicadas; eventual remoção exige nova migration após conferir scripts e ambientes antigos. |
| /api/quality/comparisons | Endpoint backend implementado para comparação cruzada; não há uma tela própria na navegação do dashboard atual. |

## 10. Configuração, segredos e operação

A configuração do Worker fica em **wrangler.jsonc**:
- Nome do Worker: meteo-data-collector.
- Entry point: src/worker.ts.
- Compatibilidade Node habilitada.
- Assets estáticos apontam para dashboard/dist e são expostos pelo binding ASSETS.
- D1 é exposto pelo binding DB.
- Cron Trigger: */5 * * * *.
- Variáveis padrão de alerta de previsão são declaradas no bloco vars e também no bloco de preview.

Segredos usados:
- WEATHER_COM_API_KEY: autenticação da fonte Weather.com.
- COLLECTOR_TRIGGER_SECRET: protege o acionamento manual e o push de teste.
- VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e, opcionalmente, VAPID_SUBJECT: entrega Web Push.

Não coloque valores de segredo no JSON versionado, no código ou em commits. A configuração da fonte usa placeholders de ambiente e o Worker faz a interpolação em tempo de execução.

### 10.1 Modo emergencial para preservar quota D1

Há três flags independentes:
- READ_ONLY_EMERGENCY=true: desativa endpoints de leitura mais custosos com resposta 503 sem consulta ao banco, preservando /api/summary.
- DISABLE_ROLLUPS=true: suspende escritas incrementais de rollup e reparo.
- DISABLE_ALERTS=true: suspende as consultas e entregas do subsistema de alertas.

As flags são controles operacionais e ficam desabilitadas por padrão.

## 11. Executar, testar e construir

### 11.1 Requisitos

- Node.js compatível com a versão usada na CI (Node 24).
- npm.
- Conta/configuração Cloudflare para comandos que acessam recursos remotos.
- Variáveis e secrets necessários para executar todas as integrações em produção.

### 11.2 Comandos de desenvolvimento

| Comando | Descrição |
| --- | --- |
| npm ci | Instala dependências do Worker. |
| npm run dev | Executa o Worker local com Wrangler. |
| npm run dev:dashboard | Executa somente o dashboard com Vite. |
| npm run build:dashboard | Instala dependências do dashboard e gera o build. |
| npm run build | Build do dashboard e dry-run/bundle validation do Worker; não é deploy de produção. |
| npm run typecheck | Executa verificação TypeScript do Worker. |
| npm test | Executa os testes do Worker. |
| npm --prefix dashboard ci | Instala dependências do dashboard. |
| npm --prefix dashboard run build | Typecheck e build Vite do dashboard. |
| npm --prefix dashboard test | Executa os testes do dashboard. |
| npm run migrate:local | Aplica migrations no D1 local. |
| npm run migrate:remote | Aplica migrations no D1 remoto. |
| npm run deploy | Constrói o dashboard e publica o Worker na Cloudflare. |

**Atenção:** npm run deploy e npm run migrate:remote alteram recursos remotos. Não os use como comandos de validação local. O dry-run de build é npm run build.

### 11.3 Dashboard local com API

O Vite encaminha requisições /api para o Worker local em http://localhost:8787 por padrão. É possível alterar o destino com DASHBOARD_API_TARGET. Rode o Worker e o Vite em terminais separados quando desejar desenvolver a interface integrada à API.

### 11.4 Banco local de exemplo

- npm run db:example executa scripts/sync-example-db.mjs.
- O script exporta tabelas meteorológicas selecionadas do D1 remoto para um snapshot SQL local.
- Snapshots com menos de 60 minutos podem ser reutilizados.
- O snapshot é importado para um diretório D1 local isolado em .wrangler/production-example/.
- O script usa hash SHA-256 para evitar uma importação repetida do mesmo snapshot.
- A substituição do estado local é feita a partir de um diretório candidato; em caso de falha, o estado anterior é preservado.
- npm run dev:example executa a sincronização e inicia Wrangler apontando para a persistência local isolada.

**Importante:** apesar de a execução final usar um D1 local isolado, a sincronização pode exportar dados do D1 remoto. O comando deve ser tratado como operação que acessa o banco remoto, e não como fixture puramente local.

### 11.5 Migrations

As migrations devem ser aplicadas na ordem disponível:
1. 0001_initial_schema.sql — tabelas principais de locais, observações e execuções.
2. 0002_push_subscriptions.sql — inscrições push e estado de chuva legado.
3. 0003_performance_indexes.sql — índices para consultas por local/tempo.
4. 0004_dashboard_summary.sql — tabela antiga de resumo.
5. 0005_observation_rollups.sql — rollups horários e diários.
6. 0006_forecast_alert_state.sql — deduplicação de alertas de previsão.
7. 0007_latest_weather_observations.sql — projeção de última observação e backfill inicial.
8. 0008_hourly_wind_gust_min.sql — adiciona a coluna de mínimo de rajada ausente no schema inicial de rollup.
9. 0009_backfill_rollups.sql — preenche histórico de rollups e aplica retenção horária.
10. 0012_operational_alert_state.sql — estado de indisponibilidade e recuperação operacional.
11. 0013_dashboard_indicator_analytics.sql — amplia o modelo atual e as estatísticas de indicadores/cache.

Não existem arquivos 0010 e 0011 no diretório de migrations deste snapshot; não se deve presumir seu conteúdo. A migration 0013 deve estar aplicada antes de executar código que consulte as colunas e tabelas adicionadas por ela.

## 12. CI e estratégia de testes

O workflow **.github/workflows/ci.yml** é acionado em pull requests e em pushes para main e pi-pipeline. Ele usa Node 24 e executa:
1. Checkout.
2. Instalação de dependências do Worker.
3. Auditoria npm do Worker (a etapa está marcada continue-on-error).
4. Typecheck do Worker.
5. Testes do Worker.
6. Build do dashboard e validação do bundle do Worker.
7. Auditoria npm do dashboard (também continue-on-error).
8. Testes do dashboard.

### 12.1 Cobertura por conjunto de testes

| Arquivo(s) | Escopo principal |
| --- | --- |
| tests/collector.test.ts | Orquestração de coleta, persistência, concorrência, isolamento de falhas e execução. |
| tests/config.test.ts | Validação do JSON de fontes, parâmetros, locais e normalização. |
| tests/request.test.ts | Montagem de URL, parâmetros, headers, corpo, timeout e interpolação. |
| tests/json-path.test.ts | Parser/avaliador de caminhos JSON. |
| tests/normalize.test.ts | Extração de campos, timestamps, valores nulos e normalização. |
| tests/units.test.ts | Conversões de unidade e rejeição de unidade inválida. |
| tests/latest-observations.test.ts | Projeção de último estado e proteção contra timestamp fora de ordem. |
| tests/rollups.test.ts | Cálculo dos rollups e consistência diária/horária. |
| tests/incremental-rollups.test.ts | Escrita incremental, reparo, retenção e planos de consulta. |
| tests/read-path-parity.test.ts | Paridade entre caminhos de leitura e dados derivados. |
| tests/timestamp-comparison.test.ts | Comparações e tratamento de timestamps/SQL. |
| tests/dashboard.test.ts | Rotas e respostas da API do dashboard. |
| tests/daily-indicators.test.ts | Leitura e agregação diária para Indicadores. |
| tests/forecast.test.ts | Mapeamento e cliente da previsão. |
| tests/forecast-alerts.test.ts | Regras, limiares e deduplicação de alertas da previsão. |
| tests/operational-alerts.test.ts | Falhas consecutivas, transições offline e recuperação. |
| tests/push.test.ts | Inscrições, entrega, VAPID e limpeza de endpoints expirados. |
| tests/emergency-mode.test.ts | Respostas em modo emergencial de economia de leituras D1. |
| tests/example-db-script.test.mjs | Cache, hash, importação isolada e segurança do sincronizador de exemplo. |
| dashboard/src/currentReadings.test.ts | Filtros, timestamps e comparações dos cards atuais. |
| dashboard/src/metrics.test.ts | Estatísticas de período, comparação entre estações e precipitação acumulada. |
| dashboard/src/windRose.test.ts | Contagem e agrupamento da rosa dos ventos. |
| dashboard/src/i18n.test.ts | Catálogos e tradução dinâmica dos textos. |

## 13. Mapa do repositório

### Raiz

| Caminho | Responsabilidade |
| --- | --- |
| README.md | Introdução, funcionalidades e instruções de uso. |
| LICENSE | Licença do projeto. |
| package.json / package-lock.json | Scripts, dependências e versões do backend/testes. |
| wrangler.jsonc | Entry point, assets, D1, cron e variáveis do Worker. |
| tsconfig.json | Configuração TypeScript do Worker. |
| vitest.config.ts | Configuração de testes do backend. |
| .gitignore | Arquivos e diretórios ignorados pelo Git. |
| .github/workflows/ci.yml | Pipeline de validação em GitHub Actions. |

### src/config/

| Arquivo | Responsabilidade |
| --- | --- |
| config.ts | Importa, valida, armazena em cache e filtra a configuração. |
| weather-sources.json | Fontes, locais, requisições e mapeamento meteorológico atuais. |

### src/collector/

| Arquivo | Responsabilidade |
| --- | --- |
| collector.ts | Orquestra tarefas, concorrência, timeouts, isolamento, persistência, logs e rollups. |
| request.ts | Monta requests HTTP e resolve variáveis interpoladas. |
| json-path.ts | Parser e leitura de caminhos na resposta JSON. |
| normalize.ts | Converte payloads de provedores para o modelo canônico. |
| units.ts | Conversões de unidades físicas. |
| validate.ts | Validação profunda da configuração das fontes. |
| types.ts | Tipos de fontes, requests, normalização e observações. |

### src/db/

| Arquivo | Responsabilidade |
| --- | --- |
| types.ts | Bindings e flags do ambiente Cloudflare. |
| locations.ts | Upsert e resolução de locais. |
| observations.ts | Inserção idempotente do histórico bruto. |
| latest.ts | Projeção de última observação e consulta auxiliar usada pelo fluxo legado. |
| rollups.ts | Atualização incremental, agregação horária/diária, reparo e retenção. |
| runs.ts | Criação/finalização de execuções e log por request. |
| comparisons.ts | Pareamento e comparação de observações de fontes diferentes. |
| effective-current.ts | Resolvedor de valor efetivo entre fontes; não está conectado ao endpoint atual de resumo. |

### src/dashboard/

| Arquivo | Responsabilidade |
| --- | --- |
| api.ts | Roteamento e validação de parâmetros da API de dashboard. |
| aggregate.ts | Consulta de estações, rollups horários, observações de alta resolução, alinhamento e amostras de precipitação. |
| summary.ts | Consulta de resumos por fonte/estação em latest_weather_observations. |
| indicators.ts | Modelo de leitura diário e cache de indicadores. |

### src/forecast/

| Arquivo | Responsabilidade |
| --- | --- |
| api.ts | Handler do endpoint de previsão. |
| open-meteo.ts | Cliente Open-Meteo, mapeamento, cache e coordenadas da previsão. |
| types.ts | Tipos da resposta de previsão e payload bruto usado. |

### src/push/

| Arquivo | Responsabilidade |
| --- | --- |
| api.ts | Rotas de chave pública, inscrição e cancelamento de inscrição. |
| subscriptions.ts | Persistência e consulta de inscrições anônimas. |
| send.ts | Envio em lote e limpeza de endpoints expirados. |
| vapid.ts | Conversão/validação de chaves VAPID. |
| alerts.ts | Contém runRainAlerts, legado de início de chuva, e buildPushSendOptions, helper VAPID usado pelo Worker ativo. |
| rain.ts | Detecção de transição seca→chuva do fluxo legado. |
| operational.ts | Detecção de falhas de fonte/estação e recuperação. |
| forecast.ts | Regras de alerta de previsão e deduplicação. |

### dashboard/

| Caminho | Responsabilidade |
| --- | --- |
| package.json / package-lock.json | Dependências e scripts do frontend. |
| index.html | Documento HTML e carregamento do bundle estático ECharts. |
| vite.config.ts | React, PWA, proxy da API e configuração Vitest. |
| tsconfig.json | Configuração TypeScript do dashboard. |
| public/echarts.min.js | Distribuição estática do Apache ECharts. |
| public/sw.js | Precaching, recebimento de push e clique de notificações. |
| public/pwa-192x192.png, pwa-512x512.png | Ícones PWA. |
| scripts/gen-icons.mjs | Gera os ícones PNG PWA. |

### dashboard/src/

| Arquivo | Responsabilidade |
| --- | --- |
| main.tsx | Inicializa React, i18n, aplicação e seletor de idioma. |
| App.tsx | Navegação, estado compartilhado, carregamento e filtros das três áreas. |
| Indicators.tsx | Interface e cálculos da área Indicadores. |
| CurrentReadings.tsx | Cards de última leitura por fonte/estação e desvio percentual. |
| SourceStationSelector.tsx | Seleção compartilhada de fontes e estações. |
| WeatherCharts.tsx | Séries históricas, overlays de previsão e rosa dos ventos. |
| EChart.tsx | Wrapper React de inicialização, atualização e descarte do ECharts. |
| DataExport.tsx | Seleção de campos/locais/período e geração do CSV. |
| NotificationSettings.tsx | Estado de permissão e inscrição Web Push no navegador. |
| LanguageSelector.tsx | Seletor de idioma. |
| i18n.tsx | Contexto, detecção, persistência e tradução dinâmica. |
| locales/pt-BR.ts, locales/en.ts, locales/es.ts | Catálogos de idioma. |
| api.ts | Cliente dos endpoints do Worker. |
| forecast.ts | Cliente não bloqueante do endpoint de previsão. |
| push.ts | Registro do Service Worker e fluxo de inscrição/cancelamento push. |
| currentReadings.ts | Helpers de filtros, médias, desvio percentual e formatação dos cards. |
| metrics.ts | Helpers de estatísticas/comparação de período usados pelo módulo PeriodComparison existente. |
| PeriodComparison.tsx | Tela/componente de comparação por período; não montado em App.tsx no snapshot atual. |
| windRose.ts | Conversão de observações em contagens para a rosa dos ventos. |
| source.ts | Rótulos legíveis das fontes. |
| types.ts | Contratos de dados entre API e dashboard. |
| echarts.d.ts | Declaração TypeScript do objeto global ECharts. |
| index.css | Layout, responsividade e estilos dos componentes. |
| test-setup.ts | Preparação do ambiente de teste frontend. |
| currentReadings.test.ts, metrics.test.ts, windRose.test.ts, i18n.test.ts | Testes unitários do dashboard. |

### migrations/

As migrations versionam schema e backfills do D1. O histórico e a função de cada migration estão descritos na seção 11.5.

### tests/

Os testes de backend cobrem o coletor, parsing, normalização, unidades, banco, rollups, API, previsão, alertas e modo emergencial. tests/fixtures/ contém payload de exemplo de Weather.com usado nos testes.

### docs/

Documentação técnica complementar:
- ADDING-AN-API.md: como integrar uma nova fonte meteorológica.
- ADDING-A-LOCATION.md: como adicionar local a uma fonte existente.
- MIGRATIONS.md: aplicação e cuidados com migrations.
- PUSH-NOTIFICATIONS.md: configuração e operação do Web Push.
- RUNNING-LOCALLY.md: execução local.
- SECRETS.md: variáveis e secrets necessários.
- incremental-rollups.md: estratégia de atualização incremental e reparo.
- performance-rollups-analysis.md: histórico e análise de otimização de leituras.
- emergency-d1-mode.md: modos de preservação da quota D1.
- open-meteo-current-source.md: integração de observações atuais do Open-Meteo.
- source-comparisons.md: regras de comparação cruzada das fontes.
- source-fallback.md: documentação da estratégia de fallback/resolução de fontes; verificar a seção de recursos não conectados antes de assumir que está ativa no dashboard.
- REPOSITORY-GUIDE.md (este arquivo): visão consolidada de arquitetura, funcionalidades e fluxos.

### scripts/

sync-example-db.mjs cria/atualiza uma cópia local isolada de tabelas meteorológicas exportadas do D1 remoto, com cache por idade/hash e importação por diretório candidato.

## 14. Limitações e fronteiras conhecidas

1. **Fontes atuais:** o JSON ativo deste snapshot configura Weather.com PWS e Open-Meteo Current para quatro localidades. O código é genérico, mas integração com outros provedores depende de mapear payload, unidades, timestamp e identificadores.
2. **Dados atuais não consolidados:** o endpoint /api/summary devolve a última observação de cada fonte/estação separadamente. O módulo de valor efetivo existe, mas não está conectado ao endpoint/tela atual.
3. **Desvio percentual não é desvio padrão:** os percentuais dos cards atuais são diferença relativa à média aritmética das estações visíveis da mesma fonte. Não calculam variância ou desvio padrão.
4. **Comparação de período não está montada:** PeriodComparison.tsx e seus helpers existem, mas App.tsx não os apresenta.
5. **Comparação de qualidade é API-only:** o endpoint existe, mas não há tela dedicada na navegação atual.
6. **Alerta de início de chuva é legado:** há código e tabela de estado, mas o Worker ativo não invoca essa rotina.
7. **Direção do vento:** a média aritmética simples no rollup horário não é circularmente correta.
8. **Precipitação do Open-Meteo:** a coluna canônica de precipitação pode representar semânticas diferentes entre fontes; o helper de acumulado baseado em contador cumulativo é específico da fonte Weather.com e evita assumir que o valor por intervalo do Open-Meteo é contador.
9. **Precipitação acumulada em janelas longas:** o endpoint de amostras brutas é limitado a janelas de até 48 horas; a implementação de comparação de período prevê estimativa baseada em taxa horária em períodos maiores, caso o componente seja integrado.
10. **Previsão:** usa coordenadas fixas da estação principal de Ijuí; não é uma previsão individual por estação e não é armazenada historicamente.
11. **Indicadores:** disponibilidade é cobertura horária (ao menos uma amostra por hora), e não uptime real por minuto. Os indicadores usam dias UTC completos.
12. **Estado Offline difere entre telas:** cards atuais usam atraso acima de 15 minutos para sinalizar Offline; Indicadores usa faixa Delayed até 60 minutos.
13. **Sem autenticação de usuário:** os endpoints de inscrição push são anônimos e identificados pelo endpoint do navegador; a proteção do acionamento manual/teste usa segredo compartilhado.
14. **Limite de consulta histórica:** o backend limita janelas a 30 dias.
15. **Retenção:** rollups horários expiram após 180 dias, mas observações brutas e rollups diários são mantidos pela rotina atual.

## 15. Fluxos operacionais resumidos

### 15.1 Adicionar uma nova fonte

1. Identificar endpoint, autenticação, rate limits e payload do provedor.
2. Adicionar uma entrada em src/config/weather-sources.json.
3. Declarar locais e parâmetros de chamada requeridos.
4. Selecionar o objeto da observação e mapear timestamp/campos.
5. Declarar unidades de origem e campos obrigatórios.
6. Validar o JSON com validateConfig.
7. Criar ou adaptar fixtures e testes de request/normalização/unidades.
8. Verificar se os dados aparecem em resumo, rollup e dashboard.
9. Configurar os secrets necessários na Cloudflare sem versioná-los.

Guia detalhado: [ADDING-AN-API.md](ADDING-AN-API.md).

### 15.2 Adicionar uma localidade a uma fonte

1. Incluir ID único, nome, identificador externo e coordenadas na fonte.
2. Fornecer todos os valores exigidos por location_param ou location_params.
3. Executar a validação e testes.
4. Confirmar que o coletor criou/atualizou weather_locations e passou a persistir observações.

Guia detalhado: [ADDING-A-LOCATION.md](ADDING-A-LOCATION.md).

### 15.3 Investigar falha de coleta

1. Consultar collector_runs para o status e os contadores da execução.
2. Consultar collector_requests pelo run_id para localizar fonte/local, status HTTP, duração e erro.
3. Conferir segredo, URL, timeout, identificadores do local e mapeamento da resposta.
4. Conferir se a observação entrou na tabela bruta e se a projeção de último estado foi atualizada.
5. Conferir logs do Worker; falha de atualização de rollup é best effort e pode ser corrigida pelo reparo horário.

### 15.4 Investigar estação atrasada/offline

1. Conferir weather_locations e latest_weather_observations.
2. Verificar observed_at mais recente e comparar com o limite de 15 min dos cards.
3. Consultar os últimos registros em collector_requests.
4. Para alerta operacional, verificar operational_alert_state, que controla falhas consecutivas e transições após três ciclos.
5. Distinguir atraso de leitura da classificação de alerta: o card pode indicar Offline antes de o alerta operacional ser disparado.

### 15.5 Alterar schema

1. Criar novo arquivo SQL sequencial em migrations/.
2. Atualizar tipos e queries que dependem da estrutura.
3. Cobrir a migration e os caminhos de leitura/escrita com testes.
4. Aplicar primeiro no banco local.
5. Validar build/testes e revisar impacto de quota e performance.
6. Aplicar no remoto somente em fluxo de implantação aprovado.

Guia detalhado: [MIGRATIONS.md](MIGRATIONS.md).

## 16. Critério para manter esta documentação

Ao alterar o repositório, atualizar este guia quando mudar algum destes itens:
- Pipeline de coleta, normalização ou configuração de fonte.
- Tabelas, migrations, retenção ou estratégia de rollup.
- Rotas de API, limites ou modos emergenciais.
- Funcionalidades/telas do dashboard, cálculos ou filtros.
- Regras de alertas, thresholds, deduplicação ou fluxo push.
- Comandos operacionais, CI ou processo de desenvolvimento local.
- Estado de um módulo descrito aqui como legado/não conectado que passe a ser ativado, ou vice-versa.

A descrição de funcionalidades deve acompanhar o código integrado, e não somente planos, nomes de arquivos, comentários históricos ou documentação de versões anteriores.
