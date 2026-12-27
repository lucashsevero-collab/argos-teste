// Radical de palavras em português, para a busca achar "livros" a partir de "livro".
// Algoritmo Snowball (snowballstem.org), o mesmo que o PostgreSQL usa; test/dados/radicais.json confere a igualdade.
const V = 'aeiouáéíóúâêô';
const byLength = s => s.split(' ').sort((a, b) => b.length - a.length);
const STANDARD = [
  ['', 'eza ezas ico ica icos icas ismo ismos ável ível ista istas oso osa osos osas amento amentos imento imentos adora ador aça~o adoras adores aço~es ante antes ância'],
  ['log', 'logia logias'], ['u', 'uça~o uço~es'], ['ente', 'ência ências'], ['amente', 'amente'], ['mente', 'mente'], ['idade', 'idade idades'], ['iva', 'iva ivo ivas ivos'], ['ir', 'ira iras'],
].flatMap(([kind, list]) => list.split(' ').map(s => [s, kind])).sort((a, b) => b[0].length - a[0].length);
const VERB = byLength('ada ida ia aria eria iria ará ara erá era irá ava asse esse isse aste este iste ei arei erei irei am iam ariam eriam iriam aram eram iram avam em arem erem irem assem essem issem ado ido ando endo indo ara~o era~o ira~o ar er ir as adas idas ias arias erias irias arás aras erás eras irás avas es ardes erdes irdes ares eres ires asses esses isses astes estes istes is ais eis íeis aríeis eríeis iríeis áreis areis éreis ereis íreis ireis ásseis ésseis ísseis áveis ados idos ámos amos íamos aríamos eríamos iríamos áramos éramos íramos ávamos emos aremos eremos iremos ássemos êssemos íssemos imos armos ermos irmos eu iu ou ira iras');

// Palavras comuns demais para valerem na busca por flexão
const COMMON = new Set('de a o que e do da em um para com não uma os no se na por mais as dos como mas ao ele das à seu sua ou quando muito nos já eu também só pelo pela até isso ela entre depois sem mesmo aos seus quem nas me esse eles você essa num nem suas meu às minha numa pelos elas qual nós lhe deles essas esses pelas este dele tu te vocês vos lhes meus minhas teu tua teus tuas nosso nossa nossos nossas dela delas esta estes estas aquele aquela aqueles aquelas isto aquilo estou está estamos estão estive esteve estivemos estiveram estava estávamos estavam estivera estivéramos esteja estejamos estejam estivesse estivéssemos estivessem estiver estivermos estiverem hei há havemos hão houve houvemos houveram houvera houvéramos haja hajamos hajam houvesse houvéssemos houvessem houver houvermos houverem houverei houverá houveremos houverão houveria houveríamos houveriam sou somos são era éramos eram fui foi fomos foram fora fôramos seja sejamos sejam fosse fôssemos fossem for formos forem serei será seremos serão seria seríamos seriam tenho tem temos tém tinha tínhamos tinham tive teve tivemos tiveram tivera tivéramos tenha tenhamos tenham tivesse tivéssemos tivessem tiver tivermos tiverem terei terá teremos terão teria teríamos teriam'.split(' '));

// Devolve null para as palavras comuns
export function stem(word) {
  if (COMMON.has(word)) return null;
  let w = word.replaceAll('ã', 'a~').replaceAll('õ', 'o~');
  const vowel = i => V.includes(w[i]), n = w.length;
  const next = (from, isVowel) => { for (let i = from; i < n; i++) if (vowel(i) === isVowel) return i + 1; return n; };
  // Regiões da palavra em que cada terminação pode ser retirada
  const rv = n < 3 ? n : !vowel(1) ? next(2, true) : vowel(0) ? next(2, false) : 3;
  const region = from => next(next(from, true), false), r1 = region(0), r2 = region(r1);
  const ends = (s, from) => w.endsWith(s) && w.length - s.length >= from;
  const cut = (s, from, put = '') => ends(s, from) && (w = w.slice(0, w.length - s.length) + put, true);

  function standard() {
    const [s, kind] = STANDARD.find(([x]) => w.endsWith(x)) ?? []; if (!s) return false;
    if (kind === 'ir') return w.at(-s.length - 1) === 'e' && cut(s, rv, 'ir');
    if (kind === 'amente') {
      if (!cut(s, r1)) return false;
      const more = ['iv', 'os', 'ic', 'ad'].find(x => w.endsWith(x)); if (more && cut(more, r2) && more === 'iv') cut('at', r2);
      return true;
    }
    if (!cut(s, r2, ['log', 'u', 'ente'].includes(kind) ? kind : '')) return false;
    const more = { mente: ['ante', 'avel', 'ível'], idade: ['abil', 'ic', 'iv'], iva: ['at'] }[kind]?.find(x => w.endsWith(x)); if (more) cut(more, r2);
    return true;
  }
  const verb = () => { const s = VERB.find(x => ends(x, rv)); return !!s && cut(s, rv); };

  if (standard() || verb()) { if (w.endsWith('ci')) cut('i', rv); }
  else { const s = ['os', 'a', 'i', 'o', 'á', 'í', 'ó'].find(x => w.endsWith(x)); if (s) cut(s, rv); }
  if (w.endsWith('ç')) w = w.slice(0, -1) + 'c';
  else if (['e', 'é', 'ê'].some(x => cut(x, rv)) && (w.endsWith('gu') || w.endsWith('ci'))) cut(w.at(-1), rv);
  return w.replaceAll('a~', 'ã').replaceAll('o~', 'õ');
}
