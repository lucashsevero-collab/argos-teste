// Ensaio em página privada: faz o papel do Android usando o banco de arquivos do navegador (IndexedDB).
// Não grava como o aplicativo: limpar os dados do navegador apaga tudo. Serve só para avaliar com dados fictícios.
const aviso = (titulo, texto, botao) => { const g = document.getElementById('gate'); g.innerHTML = '<form class="f"><h1></h1><p></p></form>'; g.querySelector('h1').textContent = titulo; g.querySelector('p').textContent = texto; if (botao) { const b = Object.assign(document.createElement('button'), { type: 'button', className: 'go', textContent: 'Tentar de novo', onclick: () => location.reload() }); g.firstChild.append(b); } };
const pedido = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
try {
  // Só uma aba por vez: duas gravando ao mesmo tempo apagariam o trabalho uma da outra
  if (!navigator.locks) throw new Error('Este navegador não permite garantir uma única aba.');
  const minha = await new Promise(ok => { navigator.locks.request('argos-ensaio', { ifAvailable: true }, trava => { ok(!!trava); return trava ? new Promise(() => {}) : null; }); });
  if (!minha) aviso('O ARGOS já está aberto', 'Ele está aberto em outra aba deste navegador. Feche a outra aba para usar aqui.', true);
  else {
    const abrir = indexedDB.open('argos-ensaio', 1); abrir.onupgradeneeded = () => abrir.result.createObjectStore('arquivos');
    const db = await pedido(abrir), arquivos = new Map(), T = 'arquivos';
    const l = db.transaction(T).objectStore(T), [nomes, textos] = await Promise.all([pedido(l.getAllKeys()), pedido(l.getAll())]); nomes.forEach((n, i) => arquivos.set(n, textos[i]));
    // true: concedido; false: negado; null: o navegador não informa
    const guardado = await (async () => (navigator.storage?.persist ? await navigator.storage.persist() : null))().catch(() => null);
    // Só responde depois que o navegador confirma que a gravação chegou ao armazenamento
    const mudar = fn => new Promise(ok => {
      try { const t = db.transaction(T, 'readwrite', { durability: 'strict' }); fn(t.objectStore(T)); t.oncomplete = () => ok(''); t.onabort = t.onerror = e => { const x = t.error ?? e.target.error; ok(x?.name === 'QuotaExceededError' ? 'espaco' : `gravação interrompida, talvez por falta de espaço (${x?.name ?? 'sem motivo informado'})`); }; }
      catch (e) { ok(String(e.message)); }
    });
    const depois = (r, fn) => { if (!r) fn(); return r; };
    const programa = await fetch('versao.txt').then(r => (r.ok ? r.text() : 'desconhecida'), () => 'desconhecida');
    globalThis.ArgosAndroid = {
      ler: n => (arquivos.has(n) ? '1' + arquivos.get(n) : '0'), existe: n => arquivos.has(n),
      gravar: async (n, texto) => depois(await mudar(s => s.put(texto, n)), () => arquivos.set(n, texto)),
      renomear: async (a, b) => { const x = arquivos.get(a); return depois(await mudar(s => { s.put(x, b); s.delete(a); }), () => { arquivos.set(b, x); arquivos.delete(a); }); },
      apagar: async n => depois(await mudar(s => s.delete(n)), () => arquivos.delete(n)),
      listar: p => JSON.stringify([...arquivos.keys()].filter(n => n.startsWith(p + '/')).map(n => n.slice(p.length + 1)).sort()),
      async exportar(id, nome, tipo, texto) {
        try {
          const u = URL.createObjectURL(new Blob([texto], { type: tipo })); Object.assign(document.createElement('a'), { href: u, download: nome }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
          window.argosExportado(id, 'entregue', '');
        } catch (e) { window.argosExportado(id, e.code === 'declined' ? 'cancelado' : 'falhou', ['unavailable', 'host_unavailable'].includes(e.code) ? 'Abra esta página no Chrome do celular para salvar o arquivo.' : 'Tente de novo em instantes.'); }
      },
      copiar: t => navigator.clipboard.writeText(t).then(() => true, () => false),
      info: () => JSON.stringify({ versao: '0.1-navegador.8', modelo: navigator.userAgentData?.platform ?? 'navegador', android: 'navegador', memoriaMB: (navigator.deviceMemory ?? 0) * 1024, quedas: 'não medido no navegador', protegido: guardado, programa, ambiente: 'Teste' }),
      prefixo: 'TESTE-', ondeGuardar: 'O navegador salva o arquivo em Downloads. Depois, envie-o para fora do celular.', quandoSome: 'os dados do navegador forem limpos',
    };
    await import('./local.js');
  }
} catch (e) { console.error(e); aviso('O ARGOS não abriu', `${e.message ?? e} Envie uma captura desta tela.`, true); }
