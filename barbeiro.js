/* ============================================================
 *  NOBRE BARBER · Painel do barbeiro (barbeiro.html)
 *
 *  Entra com o PIN. Mostra as reservas
 *  de cada dia separadas em Manhã / Tarde / Noite, com botões de
 *  Cancelar, WhatsApp do cliente e "Enviar lista do período".
 *  No topo, "Lembrar clientes de amanhã" (só quem está PAGO).
 *  Tudo que tem nome e telefone só vem do servidor com o PIN certo.
 * ============================================================ */
(function () {
  'use strict';

  var API_URL = (window.NOBRE_CONFIG || {}).API_URL || '';
  var KEY_PIN = 'nobre-barbeiro-pin';
  var ATUALIZA_MS = 60000;   // recarrega a lista a cada 1 min
  var ANO = 2026;
  var SEMANA_CURTA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  // Manhã 06:30-12:30 · Tarde 13:00-18:00 · Noite 18:30-23:30
  var PERIODOS = [
    { nome: 'Manhã', faixa: '06:30 às 12:30', de: 0, ate: 780 },
    { nome: 'Tarde', faixa: '13:10 às 17:50', de: 780, ate: 1110 },
    { nome: 'Noite', faixa: '18:30 às 23:10', de: 1110, ate: 1440 },
  ];
  var ROTULO = {
    PAGO: 'Pix enviado · conferir comprovante',
    PENDENTE: 'Aguardando o Pix',
    CANCELADO: 'Cancelado',
    EXPIRADO: 'Expirou (não pagou a tempo)',
  };

  var $ = function (id) { return document.getElementById(id); };
  var pin = lerPin();
  var dados = null;          // resposta do barbeiro_listar
  var diaSel = null;
  var verTodos = false;

  // ---------- Utilidades ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function brl(v) { return 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(',00', ''); }
  function minutos(h) { var p = h.split(':'); return Number(p[0]) * 60 + Number(p[1]); }
  function diaSemana(d) { var p = d.split('/'); return SEMANA_CURTA[new Date(ANO, Number(p[1]) - 1, Number(p[0])).getDay()]; }
  function hora(ms) { var d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function ativo(r) { return r.status === 'PAGO' || r.status === 'PENDENTE'; }
  var tt;
  function toast(t) { $('toastTxt').textContent = t; $('toast').classList.add('show'); clearTimeout(tt); tt = setTimeout(function () { $('toast').classList.remove('show'); }, 3600); }
  function lerPin() { try { return localStorage.getItem(KEY_PIN) || ''; } catch (e) { return ''; } }
  function salvarPin(p) { try { if (p) localStorage.setItem(KEY_PIN, p); else localStorage.removeItem(KEY_PIN); } catch (e) { } }

  function api(body, keepalive) {
    body.pin = pin;
    var ctrl = window.AbortController ? new AbortController() : null, t;
    if (ctrl) t = setTimeout(function () { ctrl.abort(); }, 25000);
    return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), keepalive: !!keepalive, signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { clearTimeout(t); return r.json(); }, function (e) { clearTimeout(t); throw e; });
  }

  // Erros que mandam de volta pro login
  function tratarErro(r) {
    if (r.erro === 'pin_errado' || r.erro === 'pin_nao_configurado' || r.erro === 'bloqueado') {
      pin = ''; salvarPin(''); mostrarLogin(r.msg); return true;
    }
    if (r.erro === 'acao_invalida') {
      mostrarLogin('Painel indisponível no momento. Fala com o administrador.');
      return true;
    }
    toast(r.msg || 'Deu um erro. Tenta de novo.');
    return false;
  }

  // ---------- Login ----------
  function mostrarLogin(msg) {
    $('telaLogin').hidden = false; $('telaAgenda').hidden = true; $('sair').hidden = true;
    $('erroLogin').textContent = msg || '';
    $('entrar').disabled = false; $('entrar').textContent = 'Entrar';
  }
  function entrar() {
    var p = $('pin').value.trim();
    if (!p) { $('erroLogin').textContent = 'Digite o PIN.'; return; }
    pin = p; $('entrar').disabled = true; $('entrar').innerHTML = '<span class="spin"></span>Entrando…';
    carregar(true);
  }
  $('entrar').addEventListener('click', entrar);
  $('pin').addEventListener('keydown', function (e) { if (e.key === 'Enter') entrar(); });
  $('sair').addEventListener('click', function () { pin = ''; salvarPin(''); dados = null; $('pin').value = ''; mostrarLogin(''); });

  // ---------- Carregar a lista ----------
  var carregando = false;
  function carregar(doLogin) {
    if (!pin || carregando) return;
    carregando = true; $('atualizado').textContent = 'Atualizando…';
    api({ acao: 'barbeiro_listar' }).then(function (r) {
      carregando = false;
      if (!r.ok) { tratarErro(r); return; }
      salvarPin(pin); dados = r; dados.relogio = r.agora - Date.now();
      if (!diaSel || r.dias.indexOf(diaSel) < 0) diaSel = diaInicial(r);
      $('telaLogin').hidden = true; $('telaAgenda').hidden = false; $('sair').hidden = false;
      $('atualizado').textContent = 'Atualizado às ' + hora(Date.now());
      render(); reenviarLembrados();
    }).catch(function () {
      carregando = false;
      if (doLogin || !dados) mostrarLogin('Sem conexão com o servidor. Confere a internet e tenta de novo.');
      else { $('atualizado').textContent = 'Sem conexão. Toque em Atualizar.'; }
    });
  }
  // Se hoje é dia de atendimento, abre nele. Senão, no primeiro dia.
  function diaInicial(r) {
    var agora = new Date(r.agora - 3 * 3600000);  // horário de Fortaleza (UTC-3)
    var hoje = String(agora.getUTCDate()).padStart(2, '0') + '/' + String(agora.getUTCMonth() + 1).padStart(2, '0');
    return r.dias.indexOf(hoje) >= 0 ? hoje : r.dias[0];
  }

  // ---------- Desenhar ----------
  function doDia(d) { return dados.reservas.filter(function (r) { return r.dia === d && (verTodos || ativo(r)); }); }

  function render() {
    renderLembretes();
    // Dias
    $('dias').innerHTML = dados.dias.map(function (d) {
      var n = dados.reservas.filter(function (r) { return r.dia === d && ativo(r); }).length;
      return '<button type="button" class="day" data-dia="' + d + '" aria-pressed="' + (d === diaSel) + '"><span class="wd">' + diaSemana(d) + '</span><span class="num">' + Number(d.split('/')[0]) + '</span><span class="mo">dez</span>' +
        '<span class="free">' + n + (n === 1 ? ' cliente' : ' clientes') + '</span></button>';
    }).join('');

    // Resumo do dia
    var ativos = dados.reservas.filter(function (r) { return r.dia === diaSel && ativo(r); });
    var pagos = ativos.filter(function (r) { return r.status === 'PAGO'; });
    var aReceber = pagos.reduce(function (s, r) { return s + r.falta; }, 0);
    $('resumo').innerHTML =
      '<div><b>' + pagos.length + '</b><span>pagaram o sinal</span></div>' +
      '<div><b>' + (ativos.length - pagos.length) + '</b><span>esperando Pix</span></div>' +
      '<div><b>' + brl(aReceber) + '</b><span>receber na hora</span></div>';

    // Períodos
    var lista = doDia(diaSel);
    $('lista').innerHTML = PERIODOS.map(function (p, i) {
      var itens = lista.filter(function (r) { var m = minutos(r.horario); return m >= p.de && m < p.ate; });
      var nAtivos = itens.filter(ativo).length;
      return '<section class="per"><div class="per-h"><h2>' + p.nome + '<small>' + p.faixa + '</small></h2><span>' + nAtivos + (nAtivos === 1 ? ' cliente' : ' clientes') + '</span></div>' +
        (itens.length ? itens.map(cartao).join('') : '<p class="vazio">Nenhum agendamento.</p>') +
        '<a class="btn ghost enviar" href="' + linkLista(i) + '" target="_blank" rel="noopener">Enviar lista do período no WhatsApp</a></section>';
    }).join('');
  }

  function cartao(r) {
    var st = ROTULO[r.status] || r.status;
    if (r.status === 'PENDENTE') st += ' · libera às ' + hora(r.expiraEm);
    var podeCancelar = r.status === 'PAGO' || r.status === 'PENDENTE';
    return '<article class="item ' + esc(r.status) + '">' +
      '<div class="item-top"><span class="h">' + esc(r.horario) + '</span><span class="n">' + esc(r.nome) + '</span></div>' +
      '<div class="svcn">' + esc(r.servico) + '</div>' +
      '<span class="st ' + esc(r.status) + '">' + esc(st) + '</span>' +
      '<div class="vals"><div><span>Total</span>' + brl(r.total) + '</div><div><span>Sinal</span>' + brl(r.sinal) + '</div><div class="falta"><span>Falta pagar</span>' + brl(r.falta) + '</div></div>' +
      '<div class="acoes">' +
      '<a class="btn wa" href="' + linkCliente(r) + '" target="_blank" rel="noopener">WhatsApp</a>' +
      (podeCancelar ? '<button class="btn danger" type="button" data-cancelar="' + esc(r.id) + '">Cancelar</button>' : '<span></span>') +
      '</div></article>';
  }

  function linkCliente(r) {
    var msg = 'Olá, ' + r.nome.split(' ')[0] + '! Aqui é da Nobre Barber, sobre seu horário de ' + r.dia + ' às ' + r.horario + ' (' + r.servico + ').';
    return 'https://wa.me/' + encodeURIComponent(r.whats) + '?text=' + encodeURIComponent(msg);
  }

  // Lista do período em texto, pronta pra mandar no WhatsApp (o barbeiro escolhe o contato)
  function linkLista(i) {
    var p = PERIODOS[i];
    var itens = dados.reservas.filter(function (r) { var m = minutos(r.horario); return r.dia === diaSel && ativo(r) && m >= p.de && m < p.ate; });
    var linhas = ['💈 Nobre Barber · ' + diaSemana(diaSel) + ' ' + diaSel + ' · ' + p.nome + ' (' + p.faixa + ')', ''];
    if (!itens.length) linhas.push('Nenhum agendamento.');
    itens.forEach(function (r) {
      linhas.push(r.horario + ' · ' + r.nome + ' · ' + r.servico + ' · falta ' + brl(r.falta) + (r.status === 'PAGO' ? ' · ✅ pagou sinal' : ' · ⏳ esperando Pix'));
    });
    if (itens.length) {
      var falta = itens.reduce(function (s, r) { return s + r.falta; }, 0);
      linhas.push('', 'Total: ' + itens.length + (itens.length === 1 ? ' cliente' : ' clientes') + ' · receber na hora ' + brl(falta));
    }
    return 'https://wa.me/?text=' + encodeURIComponent(linhas.join('\n'));
  }

  // ---------- Lembrar clientes de amanhã ----------
  // Ao tocar, o WhatsApp abre e esta página vai pro fundo. Por isso a marcação fica guardada no
  // celular (lembSalvando) até a planilha confirmar; se a internet cair, tenta de novo depois.
  var KEY_LEMB = 'nobre-barbeiro-lembrados';
  var lembSalvando = {}, lembFeito = {}, lembEnviando = {};
  try { lembSalvando = JSON.parse(localStorage.getItem(KEY_LEMB)) || {}; } catch (e) { }
  function guardarLemb() { try { localStorage.setItem(KEY_LEMB, JSON.stringify(lembSalvando)); } catch (e) { } }

  // Só pra testar antes da véspera: barbeiro.html?teste=22-12 finge que amanhã é 22/12
  var DIA_TESTE = (/[?&]teste=([0-9]{2})-([0-9]{2})/.exec(location.search) || []).slice(1).join('/');
  function amanha() {   // '22/12', pelo relógio do servidor, no horário de Fortaleza (UTC-3)
    if (DIA_TESTE) return DIA_TESTE;
    var d = new Date(Date.now() + dados.relogio - 3 * 3600000 + 86400000);
    return String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }
  function linkLembrete(r) {   // r.whats já vem da planilha com o 55 na frente
    var msg = 'Oi, ' + r.nome + '! Lembrando do seu horário amanhã, ' + r.dia + ' às ' + r.horario + ', na Nobre Barber (' + r.servico + '). Qualquer coisa é só chamar aqui!';
    return 'https://wa.me/' + encodeURIComponent(r.whats) + '?text=' + encodeURIComponent(msg);
  }
  function renderLembretes() {
    if (!dados || !$('lembrar')) return;
    var dia = amanha();
    var lista = dados.reservas.filter(function (r) { return r.dia === dia && r.status === 'PAGO'; })
      .sort(function (a, b) { return minutos(a.horario) - minutos(b.horario); });
    function marcado(r) { return r.lembrado || lembFeito[r.id] || lembSalvando[r.id]; }
    var n = lista.filter(marcado).length;
    if (DIA_TESTE && $('lembrar').hidden) $('lembrar').open = true;
    $('lembrar').hidden = false;
    $('lembrar').classList.toggle('falta', n < lista.length);
    $('lembrarResumo').textContent = (DIA_TESTE ? 'TESTE · ' : '') + dia + ' · ' + (lista.length ? n + ' de ' + lista.length + (lista.length === 1 ? ' lembrado' : ' lembrados') : 'nenhum cliente');
    $('lembrarLista').innerHTML = lista.map(function (r) {
      var ok = marcado(r);
      return '<div class="lemb-item"><div class="item-top"><span class="h">' + esc(r.horario) + '</span><span class="n">' + esc(r.nome) + '</span></div>' +
        '<div class="svcn">' + esc(r.servico) + '</div>' +
        (ok ? '<span class="lemb-ok">✓ Lembrado' + (lembSalvando[r.id] ? ' (salvando…)' : '') + '</span>' : '') +
        '<a class="btn ' + (ok ? 'ghost' : 'wa') + '" href="' + linkLembrete(r) + '" target="_blank" rel="noopener" data-lembrar="' + esc(r.id) + '">' + (ok ? 'Enviar de novo' : 'Lembrar no WhatsApp') + '</a></div>';
    }).join('') || '<p class="vazio">Ninguém com sinal pago pra amanhã.</p>';
  }
  function salvarLembrado(id) {
    if (lembEnviando[id]) return;
    lembEnviando[id] = true;
    api({ acao: 'barbeiro_lembrado', id: id }, true).then(function (r) {
      delete lembEnviando[id];
      if (r.ok) lembFeito[id] = true;
      else if (r.erro === 'nao_encontrada' || r.erro === 'nao_pago') toast(r.msg);
      else return;   // servidor ocupado etc.: continua guardado e tenta na próxima atualização
      delete lembSalvando[id]; guardarLemb(); renderLembretes();
      if (!r.ok) carregar(false);
    }).catch(function () { delete lembEnviando[id]; });
  }
  function reenviarLembrados() { Object.keys(lembSalvando).forEach(salvarLembrado); }
  if ($('lembrarLista')) $('lembrarLista').addEventListener('click', function (e) {
    var a = e.target.closest('[data-lembrar]'); if (!a) return;   // o link abre o WhatsApp sozinho
    var id = a.dataset.lembrar;
    lembSalvando[id] = true; guardarLemb(); salvarLembrado(id);
    setTimeout(renderLembretes, 300);   // espera o link abrir antes de redesenhar
  });

  // ---------- Ações ----------
  $('dias').addEventListener('click', function (e) {
    var b = e.target.closest('.day'); if (!b) return;
    diaSel = b.dataset.dia; render();
  });
  $('verTodos').addEventListener('change', function () { verTodos = this.checked; render(); });
  $('recarregar').addEventListener('click', function () { carregar(false); });

  // Cancelar: toca uma vez, aparece "Toque de novo"; segundo toque cancela.
  var armado = null, armadoTimer = null;
  $('lista').addEventListener('click', function (e) {
    var b = e.target.closest('[data-cancelar]'); if (!b) return;
    var id = b.dataset.cancelar;
    if (armado !== id) {
      armado = id; b.textContent = 'Toque de novo';
      clearTimeout(armadoTimer); armadoTimer = setTimeout(function () { armado = null; if (b.isConnected) b.textContent = 'Cancelar'; }, 4000);
      return;
    }
    clearTimeout(armadoTimer); armado = null;
    b.disabled = true; b.textContent = 'Cancelando…';
    api({ acao: 'barbeiro_cancelar', id: id }).then(function (r) {
      if (!r.ok) { if (!tratarErro(r)) { b.disabled = false; b.textContent = 'Cancelar'; } return; }
      var item = dados.reservas.filter(function (x) { return x.id === id; })[0];
      if (item) item.status = 'CANCELADO';
      toast('Cancelado. O horário voltou pra agenda.');
      render(); carregar(false);
    }).catch(function () { b.disabled = false; b.textContent = 'Cancelar'; toast('Sem conexão. Tenta de novo.'); });
  });

  // ---------- Começo ----------
  if (!API_URL || API_URL === 'PREENCHER') { mostrarLogin('Falta colar a URL da API no config.js.'); $('entrar').disabled = true; return; }
  if (pin) carregar(true); else mostrarLogin('');
  setInterval(function () { if (dados && !document.hidden) carregar(false); }, ATUALIZA_MS);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && dados) { renderLembretes(); carregar(false); } });
})();
