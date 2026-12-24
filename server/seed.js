// Exemplo inteiramente fictício, gravado pelos mesmos comandos da interface.
import { commands } from './commands.js';

const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-'); };

export const seed = db => db.tx(async q => {
  const c = async (name, input) => (await commands[name](q, input)).id;
  const casa = await c('createArea', { title: 'Casa', standard: 'Ambientes em ordem e fáceis de cuidar.' });
  const lazer = await c('createArea', { title: 'Lazer', standard: 'Um programa ao ar livre por mês.' });
  const livros = await c('createProject', { title: 'Organizar a biblioteca de casa', outcome: 'Livros acessíveis, em uma estante só, e os repetidos doados.', area_id: casa });
  const horta = await c('createProject', { title: 'Montar uma horta na varanda', outcome: 'Quatro temperos crescendo em vasos.', area_id: casa });
  const trilha = await c('createProject', { title: 'Planejar trilha de fim de semana', outcome: 'Um dia de caminhada leve, com roteiro e transporte definidos.', area_id: lazer });
  await c('createAction', { title: 'Separar os livros para doação', project_id: livros, do_on: day(0), minutes: 30, energy: 'baixa', contexts: ['Casa'] });
  await c('createAction', { title: 'Medir a parede da estante', project_id: livros, minutes: 5, energy: 'baixa', contexts: ['Casa'] });
  await c('createAction', { title: 'Comparar três trilhas curtas', project_id: trilha, minutes: 30, energy: 'alta', priority: 'alta', contexts: ['Computador'] });
  await c('createAction', { title: 'Combinar a carona', project_id: trilha, status: 'aguardando', waiting_for: 'resposta do grupo', minutes: 5, contexts: ['Celular'] });
  await c('createAction', { title: 'Devolver o livro emprestado', status: 'planejada', do_on: day(1), due_on: day(3), minutes: 15, contexts: ['Rua'] });
  await c('createAction', { title: 'Aprender a encadernar cadernos', status: 'algum_dia', minutes: 60, energy: 'alta', contexts: ['Casa'] });
  const uso = await c('createNote', { title: 'Organizar livros por uso, não por tamanho', body: 'O que consulto toda semana fica na altura dos olhos. O resto pode seguir por assunto.\n\nVale testar com uma prateleira antes de mexer em tudo.' });
  const pequeno = await c('createNote', { title: 'Começar pequeno mantém o hábito', body: 'Nas tentativas anteriores, parei quando quis resolver tudo em um dia. Funcionou quando havia uma etapa curta e visível.' });
  const guia = await c('createNote', { type: 'resource', title: 'Guia fictício de temperos em vasos', body: 'Resumo: manjericão pede sol; hortelã precisa de um vaso só para ela.' });
  for (const [from_id, to_id, relation] of [[uso, livros, 'apoia'], [guia, horta, 'apoia'], [pequeno, horta, 'apoia'], [pequeno, uso, 'relacionado']]) await c('link', { from_id, to_id, relation });
  for (const text of ['ler sobre organização de bibliotecas', 'varanda: comprar terra e vasos pequenos', 'caminhar cedo rende mais que caminhar à tarde']) await c('capture', { text });
});
