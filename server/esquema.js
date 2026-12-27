// Esquema do banco (SQLite), criado do zero na memória a cada abertura.
// Funções próprias (now, new_id, is_uuid, is_time, is_text_list, confirmed_delete) estão em db.js.

// Nome do formato das tabelas copiadas. É o mesmo desde o incremento 4, para que as cópias continuem valendo nas duas versões.
export const SCHEMA = '002_retencao.sql';

// Colunas de cada tabela copiada. "json" e "bool" indicam como o valor aparece nas cópias e no histórico
const COLUMNS = {
  item: { id: '', type: '', title: '', body: '', sphere: '', sensitivity: '', ai_allowed: 'bool', origin: '', external_ref: '', created_at: '', updated_at: '', archived_at: '' },
  capture: { item_id: '', type: '', original_text: '', captured_at: '', processed_at: '' },
  area: { item_id: '', type: '', standard: '' },
  project: { item_id: '', type: '', outcome: '', status: '', due_on: '', area_id: '' },
  action: { item_id: '', type: '', status: '', priority: '', energy: '', minutes: '', contexts: 'json', do_on: '', due_on: '', waiting_for: '', done_at: '', project_id: '', area_id: '' },
  link: { id: '', from_id: '', to_id: '', relation: '', note: '', origin: '', created_at: '' },
  change_log: { id: '', table_name: '', row_id: '', operation: '', before: 'json', after: 'json', changed_at: '' },
};
export const TABLES = Object.keys(COLUMNS); // na ordem em que podem ser preenchidas

// Um registro como JSON, na mesma forma das cópias. "row" é o nome da tabela, new ou old
export const asJson = (table, row = table, replace = {}) => `json_object(${Object.entries(COLUMNS[table]).map(([c, kind]) => {
  const v = replace[c] ?? `${row}."${c}"`;
  return `'${c}', ` + (kind === 'json' ? `json(${v})` : kind === 'bool' ? `json(iif(${v}, 'true', 'false'))` : v);
}).join(', ')})`;
// Preenche a tabela a partir de uma lista em JSON ($1)
export const fromJson = table => {
  const cols = Object.keys(COLUMNS[table]);
  return `insert into ${table} (${cols.map(c => `"${c}"`).join(', ')}) select ${cols.map(c => `value ->> '$.${c}'`).join(', ')} from json_each($1)`;
};

// O registro do histórico pertence a algo que já foi excluído definitivamente?
export const isOrphan = row => `case when ${row}.table_name = 'link'
  then not exists (select 1 from item where id = ${row}.before ->> 'from_id') or not exists (select 1 from item where id = ${row}.before ->> 'to_id')
  else not exists (select 1 from item where id = ${row}.row_id) end`;

const list = (column, values) => `check (${column} in (${values.split(' ').map(v => `'${v}'`).join(', ')}))`;
const day = c => `text check (date(${c}) is ${c})`; // recusa datas que não existem
const time = c => `check (${c} is null or is_time(${c}))`;
const key = `text primary key not null check (is_uuid(item_id))`;
const kind = type => `text not null default '${type}' check (type = '${type}')`;
const parent = 'foreign key (item_id, type) references item (id, type) on delete cascade';
const log = (table, op) => `insert into change_log (table_name, row_id, operation, before, after) values ('${table}', old.${table === 'link' ? 'id' : 'item_id'}, '${op}', ${asJson(table, 'old')}, ${op === 'UPDATE' ? asJson(table, 'new') : 'null'});`;

export const CREATE = `
-- Base única: tudo o que pode ser ligado na rede é um item
create table item (
  id           text primary key not null default (new_id()) check (is_uuid(id)),
  type         text not null ${list('type', 'capture action project area goal vision purpose note resource')},
  title        text not null check (length(trim(title)) > 0),
  body         text not null default '',                       -- Markdown
  sphere       text not null default 'pessoal' ${list('sphere', 'pessoal profissional')},
  sensitivity  text not null default 'comum' ${list('sensitivity', 'comum sensivel')}, -- institucional restrito: não entra no app
  ai_allowed   integer not null default 0 check (ai_allowed in (0, 1)), -- armazenar não autoriza compartilhar com IA
  origin       text not null default 'operador' ${list('origin', 'operador importacao ia')},
  external_ref text unique,                                    -- ex.: id do Notion; torna a importação repetível
  created_at   text not null default (now()) ${time('created_at')},
  updated_at   text not null default (now()) ${time('updated_at')},
  archived_at  text ${time('archived_at')},                    -- arquivar, não apagar
  unique (id, type),
  check (not (ai_allowed and sensitivity = 'sensivel')),       -- sensível nunca segue para IA nesta versão
  -- Na v0.1, nenhum item pode ser liberado para IA. Retirar esta trava exige nova autorização do operador.
  constraint ia_bloqueada check (not ai_allowed)
) strict;

create table capture (
  item_id       ${key},
  type          ${kind('capture')},
  original_text text not null,                                 -- texto como foi capturado; imutável
  captured_at   text not null default (now()) ${time('captured_at')},
  processed_at  text ${time('processed_at')},
  ${parent}
) strict;

create table area (
  item_id  ${key},
  type     ${kind('area')},
  standard text not null default '',                           -- padrão a manter
  ${parent}
) strict;

create table project (
  item_id ${key},
  type    ${kind('project')},
  outcome text not null default '',                            -- resultado desejado
  status  text not null default 'ativo' ${list('status', 'ativo pausado algum_dia concluido')},
  due_on  ${day('due_on')},
  area_id text references area (item_id) on delete restrict,
  ${parent}
) strict;

create table action (
  item_id     ${key},
  type        ${kind('action')},
  status      text not null default 'proxima' ${list('status', 'proxima planejada aguardando algum_dia feita')},
  priority    text ${list('priority', 'alta media baixa')},
  energy      text ${list('energy', 'alta baixa')},
  minutes     integer check (minutes in (5, 15, 30, 60)),      -- 60 = 60 ou mais
  contexts    text not null default '[]' check (is_text_list(contexts)), -- lista em JSON
  do_on       ${day('do_on')},                                 -- data planejada
  due_on      ${day('due_on')},                                -- prazo real
  waiting_for text,
  done_at     text ${time('done_at')},
  project_id  text references project (item_id) on delete restrict,
  area_id     text references area (item_id) on delete restrict,
  check ((status = 'feita') = (done_at is not null)),
  check (status <> 'aguardando' or waiting_for is not null),
  ${parent}
) strict;

-- Rede de conhecimento: qualquer item se liga a qualquer item
create table link (
  id         text primary key not null default (new_id()) check (is_uuid(id)),
  from_id    text not null references item (id) on delete restrict,
  to_id      text not null references item (id) on delete restrict,
  relation   text not null default 'relacionado' ${list('relation', 'relacionado originou apoia aprendizado_de contradiz')},
  note       text not null default '',
  origin     text not null default 'operador' ${list('origin', 'operador importacao ia')},
  created_at text not null default (now()) ${time('created_at')},
  check (from_id <> to_id),
  unique (from_id, to_id, relation)
) strict;

create index link_to_idx on link (to_id);
create index action_project_idx on action (project_id);

-- Rastreabilidade: histórico de alterações e exclusões, somente de acréscimo
create table change_log (
  id         integer primary key autoincrement,
  table_name text not null,
  row_id     text not null check (is_uuid(row_id)),
  operation  text not null ${list('operation', 'UPDATE DELETE')},
  before     text not null check (json_valid(before)),
  after      text check (json_valid(after)),
  changed_at text not null default (now()) ${time('changed_at')}
) strict;
create index log_row_idx on change_log (row_id);

-- O horário da última alteração do item entra no mesmo registro do histórico
create trigger item_log after update on item begin
  insert into change_log (table_name, row_id, operation, before, after) values ('item', old.id, 'UPDATE', ${asJson('item', 'old')}, ${asJson('item', 'new', { updated_at: 'now()' })});
  update item set updated_at = now() where id = new.id; -- não dispara de novo: recursive_triggers fica desligado
end;
create trigger item_gone after delete on item begin
  insert into change_log (table_name, row_id, operation, before) values ('item', old.id, 'DELETE', ${asJson('item', 'old')});
end;
${['capture', 'area', 'project', 'action', 'link'].map(t => `create trigger ${t}_log after update on ${t} begin ${log(t, 'UPDATE')} end;
create trigger ${t}_gone after delete on ${t} begin ${log(t, 'DELETE')} end;`).join('\n')}

create trigger capture_original before update on capture when new.original_text is not old.original_text or new.captured_at is not old.captured_at
begin select raise(abort, 'a captura original não pode ser alterada'); end;

-- Exclusão definitiva: só de item arquivado e com confirmação daquele item
${['item', 'capture', 'area', 'project', 'action'].map(t => `create trigger ${t}_guard before delete on ${t} begin
  select raise(abort, 'exclusão exige confirmação do item') where confirmed_delete() is not old.${t === 'item' ? 'id' : 'item_id'};${t === 'item' ? "\n  select raise(abort, 'arquive o item antes de excluir') where old.archived_at is null;" : ''}
end;`).join('\n')}

-- O histórico só aceita acréscimos enquanto o registro existir. Depois da exclusão definitiva, o histórico dele pode (e deve) sair.
create trigger log_update before update on change_log begin select raise(abort, 'operação não permitida em change_log'); end;
create trigger log_delete before delete on change_log when not (${isOrphan('old')}) begin select raise(abort, 'operação não permitida em change_log'); end;

-- Única porta de leitura da IA: uma ligação só aparece se os DOIS itens forem permitidos
create view ai_item as
  select id, type, title, body, sphere from item
  where ai_allowed and sensitivity = 'comum' and archived_at is null;
create view ai_link as
  select l.from_id, l.to_id, l.relation
  from link l join ai_item a on a.id = l.from_id join ai_item b on b.id = l.to_id
  where a.sphere = b.sphere;                                   -- pessoal e profissional não se misturam
`;

// Esvazia para uma restauração. Recriar as tabelas dispensa afrouxar as proteções acima.
export const RECREATE = `drop view ai_link; drop view ai_item; ${TABLES.toReversed().map(t => `drop table ${t};`).join(' ')} ${CREATE}`;
