# PreçoCerto — comunidade geolocalizada em Curitiba e Itaperuçu

MVP local de uma plataforma híbrida: consumidores comparam a cesta perto de onde estão, enviam etiquetas de preço e ganham pontos por contribuições confirmadas; o varejo acompanha movimentos de preço em Curitiba e Itaperuçu.

## O que está pronto

1. **Comparação geolocalizada**: cobertura separada para Curitiba e Itaperuçu, com raio de 1 a 15 km e prioridade por menor preço ou mercado mais próximo.
2. **Privacidade de localização**: o navegador pede permissão; as coordenadas são arredondadas, usadas na consulta/envio atual e não há histórico de trajetos.
3. **Envio de etiqueta**: participantes enviam foto JPG, PNG ou WebP de até 5 MB, junto com mercado, produto e preço. Em Itaperuçu, onde ainda não há lojas validadas na base, o participante informa o nome real do mercado fotografado.
4. **Validação e pontos**: duas pessoas diferentes precisam registrar o mesmo preço, produto e mercado em até 48 horas. As duas recebem 15 pontos quando a contribuição é validada. Cada conta envia até 20 etiquetas por dia, não repete o mesmo produto e mercado em 48 horas, e uma foto já enviada é recusada.
5. **Ranking e alertas**: o ranking usa contribuições confirmadas. Alertas de preço aparecem dentro do app quando uma fonte válida registra o valor-alvo.

Fotos ficam no armazenamento de objetos `CONTRIBUTION_IMAGES`; dados estruturados, pontos, alertas e referências ficam na base D1 `DB`.

## Executar localmente

```bash
pnpm install
pnpm run dev
```

Abra `http://localhost:3000`. A base local é criada e preenchida automaticamente na primeira chamada à API.

### Simular o frontend do GitHub Pages

Mantenha o backend acima em execução e, em outro terminal, inicie o frontend estático:

```bash
VITE_API_BASE_URL=http://localhost:3000 pnpm run dev:pages
```

O endereço exibido pelo Vite usa somente arquivos estáticos e chama as APIs no backend configurado por `VITE_API_BASE_URL`.

## Arquitetura de publicação

- **Frontend:** GitHub Pages, gerado em `dist-pages/` por `pnpm run build:pages`.
- **APIs:** Worker separado, responsável por `/api/**`, D1 e R2.
- **Integração:** o frontend recebe a origem HTTPS do Worker em `VITE_API_BASE_URL`; nenhuma chave ou credencial do backend entra no bundle público.
- **CORS:** o Worker aceita `https://andreabrao.github.io` por padrão. Para domínio próprio ou outra origem, configure `FRONTEND_ORIGIN` no Worker; várias origens podem ser separadas por vírgula.

## Login com Supabase

O PreçoCerto usa o **Supabase Auth** para os logins de cliente, varejista e administrador. As permissões da plataforma e os dados de preços continuam no banco do backend; o Supabase é a identidade segura de cada pessoa.

1. Crie ou escolha um projeto em [Supabase](https://supabase.com/dashboard) e, em **Authentication > Providers > Email**, habilite email/senha.
2. Em **Authentication > URL Configuration**, adicione `https://andreabrao.github.io/precocerto/` em *Site URL* e em *Redirect URLs*.
3. Em **Settings > API**, copie a **Project URL** e a chave **anon/public**. Nunca copie nem use a chave `service_role` no frontend ou no repositório.
4. No ambiente do Worker, configure `SUPABASE_URL` e `SUPABASE_ANON_KEY`; para criar o primeiro administrador, peça que a pessoa crie a conta no app, copie o **User UID** dela em **Authentication > Users** e defina `ADMIN_BOOTSTRAP_USER_ID`. A variável antiga `ADMIN_BOOTSTRAP_EMAIL` não é mais usada; administradores já cadastrados continuam valendo. Depois publique uma nova versão do backend.
5. O GitHub Pages busca essa configuração pública no Worker em tempo de execução. As variáveis `PRECOCERTO_SUPABASE_URL` e `PRECOCERTO_SUPABASE_ANON_KEY` continuam aceitas no workflow, mas são opcionais.

Mantenha **Confirm email** habilitado em *Authentication > Providers > Email*. Sem a confirmação, qualquer pessoa pode criar contas com emails de terceiros, receber um papel destinado a outra pessoa e multiplicar perfis para validar as próprias etiquetas.

## Publicar no GitHub Pages

1. Publique primeiro o backend e confirme uma URL HTTPS estável para o Worker.
2. O workflow já usa o Worker atual. Se a origem da API mudar, crie a variável `PRECOCERTO_API_BASE_URL` em **Settings > Secrets and variables > Actions > Variables** com a nova URL, sem o caminho `/api`.
3. Em **Settings > Pages > Build and deployment**, selecione **GitHub Actions**.
4. Envie as alterações para `main` ou execute manualmente o workflow **Publicar frontend no GitHub Pages**.

O workflow usa o caminho-base informado pelo próprio GitHub Pages, por isso funciona tanto em `andreabrao.github.io/precocerto/` quanto com domínio próprio. Se usar domínio próprio, inclua também a origem desse domínio em `FRONTEND_ORIGIN` no Worker.

## Aplicativo instalável (PWA)

O PreçoCerto pode ser instalado pelo botão **Instalar app**. No celular, quando o navegador não exibir o aviso automático, abra o menu do navegador e escolha **Instalar aplicativo** ou **Adicionar à tela inicial**.

O PWA guarda a estrutura visual do app para abrir novamente sem internet. Dados de comparação, alertas, contribuições e APIs não entram no cache, para evitar a exibição de preços desatualizados. A instalação funciona em `localhost` durante o desenvolvimento e requer HTTPS quando o site for publicado.

## Fluxo de comunidade

1. A pessoa entra com sua conta e escolhe um apelido.
2. Autoriza a localização aproximada e fotografa uma etiqueta.
3. Seleciona mercado/produto e informa o preço lido.
4. O sistema armazena a foto e deixa a contribuição pendente.
5. Quando uma segunda pessoa confirma a mesma oferta, ambas recebem pontos e um aviso interno.

O participante é sempre identificado pela sessão, e o ranking não expõe identificadores. Perfis anônimos do piloto antigo permanecem na base, mas não aparecem no ranking nem pontuam. Duas contas de uma mesma pessoa ainda podem se validar: não ofereça recompensas financeiras sem revisão humana.

## QR Code de NFC-e

O app reconhece localmente a URL pública de um QR Code de NFC-e do Paraná, por imagem ou colagem da URL. Ele aceita somente endereços `fazenda.pr.gov.br` nos formatos públicos de consulta e oferece um link para a consulta oficial.

- A imagem do QR e a URL da NFC-e não são enviadas ao PreçoCerto nem viram uma base de cupons.
- O recurso não tenta contornar CAPTCHA, automatizar a consulta completa da SEFA ou extrair resultados do portal.
- Para dados regionais e automatizados do Menor Preço, use apenas um canal formal, API ou licença de dados autorizada pela SEFA/PR.

## APIs do MVP

| Endpoint | Uso |
| --- | --- |
| `GET /api/comparison?basket=<ids>&lat=<latitude>&lng=<longitude>&radiusKm=8&sort=price` | Compara a cesta no raio escolhido. |
| `POST /api/community/contributors` | Cria o perfil de participação da conta autenticada. |
| `POST /api/community/contributions` | Recebe a foto da etiqueta em `multipart/form-data`. |
| `GET /api/community/summary` | Com login, retorna perfil, ranking, alertas e metas de preço. |
| `GET /api/community/leaderboard` | Retorna o ranking público do piloto. |
| `POST /api/community/alerts/preferences` | Salva um alerta de preço-alvo. |
| `POST /api/import/observations` | Recebe preço de encarte/feed autorizado e dispara alertas internos. |

As rotas de comunidade, exceto o ranking, exigem `Authorization: Bearer <token do Supabase>`.

## Preços de demonstração

Os preços iniciais de Curitiba são exemplos, gravados com `price_condition = 'demo'`. A API os devolve com `isDemo: true` e a tela os identifica como demonstração. Eles não vencem, mas somem da cidade inteira assim que ela tem ao menos um preço real válido, para que exemplo e preço real nunca sejam comparados.

## Assinatura do varejista

Cada pagamento aprovado no Mercado Pago libera um mês, contado da aprovação ou do fim do período já pago do mesmo plano. Não há renovação automática. Estorno ou contestação encerra o acesso.

## Importação por fonte autorizada

Para a importação local, copie `.dev.vars.example` para `.dev.vars` e defina uma `IMPORT_API_KEY` forte. O conector parceiro envia um `POST` para `/api/import/observations` com o cabeçalho `x-import-key`. Use o arquivo [authorized-observation.json](examples/authorized-observation.json) como contrato inicial.

Tipos de origem aceitos:

- `official_flyer`: encarte oficial com URL HTTPS obrigatória.
- `authorized_feed`: API, feed ou e-commerce com autorização formal e URL HTTPS obrigatória.
- `manual_review`: preço conferido manualmente, sujeito a revisão.

O projeto não realiza scraping de fontes sem permissão. Antes de ativar um conector externo, registre a autorização do mercado/marca e mantenha URL de origem e validade da promoção.

## Possível fonte governamental

O Menor Preço do Nota Paraná é uma referência forte para Curitiba e Itaperuçu porque consulta valores de NFC-e e usa localização para mostrar ofertas próximas. A aplicação não deve automatizar endpoints internos não documentados. O caminho correto é solicitar à SEFA/PR/Nota Paraná um canal formal de dados, permissão de integração ou uma API/documentação destinada a parceiros antes de criar um conector.

## Verificação

```bash
pnpm run db:generate
pnpm run typecheck
pnpm run build
pnpm run test
pnpm run lint
```

`pnpm run test` já roda o typecheck e o build antes dos testes. O typecheck depende de `worker-configuration.d.ts` (na raiz do projeto) para reconhecer os bindings do Worker (`DB`, `CONTRIBUTION_IMAGES`, variáveis do Supabase, etc.); como não há `wrangler.toml` versionado, esse arquivo é mantido manualmente — atualize-o se um binding novo for adicionado no ambiente de produção.
