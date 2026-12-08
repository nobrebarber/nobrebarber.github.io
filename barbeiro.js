/* ============================================================
 *  NOBRE BARBER · Painel do barbeiro (barbeiro.html)
 *
 *  Entra com o PIN. Mostra as reservas
 *  de cada dia separadas em Manhã / Tarde / Noite, com botões de
 *  Cancelar, WhatsApp do cliente e "Enviar lista do período".
 *  "Lembrar clientes" mostra quem está PAGO no dia escolhido.
 *  Cliente com 2 horários (mesmo WhatsApp) ganha a etiqueta "2 horários".
 *  Cancelados e expirados não aparecem aqui (continuam na planilha).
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
  // Abre em hoje ou no próximo dia de atendimento. Se todos já passaram, no último.
  function diaInicial(r) {
    return r.dias.filter(function (d) { return diasAte(d) >= 0; })[0] || r.dias[r.dias.length - 1];
  }

  // ---------- Desenhar ----------
  function doDia(d) { return dados.reservas.filter(function (r) { return r.dia === d && ativo(r); }); }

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

  // Horários ativos do mesmo cliente (mesmo WhatsApp), em todos os dias, em ordem
  function porHora(a, b) { return Number(a.dia.split('/')[0]) - Number(b.dia.split('/')[0]) || minutos(a.horario) - minutos(b.horario); }
  function zap(r) { return String(r.whats || '').replace(/\D/g, ''); }
  function doCliente(r) { return dados.reservas.filter(function (x) { return ativo(x) && (x.id === r.id || (zap(r) && zap(x) === zap(r))); }).sort(porHora); }
  function varios(lista) { return lista.some(function (x) { return x.nome !== lista[0].nome; }); }   // mesmo WhatsApp, nomes diferentes (pai e filho)
  var etiquetaAberta = {};   // etiquetas "2 horários" abertas, pelo id da reserva
  function etiqueta(r) {
    var l = doCliente(r); if (l.length < 2) return '';
    var aberta = !!etiquetaAberta[r.id], nomes = varios(l);
    return '<button type="button" class="dois" data-dois="' + esc(r.id) + '" aria-expanded="' + aberta + '">' + l.length + ' horários</button>' +
      '<div class="dois-lista"' + (aberta ? '' : ' hidden') + '>' + l.map(function (x) {
        return '<div>' + diaSemana(x.dia) + ', ' + esc(x.dia) + ' às ' + esc(x.horario) + (nomes ? ' · ' + esc(x.nome) : '') + '</div>';
      }).join('') + '</div>';
  }

  function cartao(r) {
    var st = ROTULO[r.status] || r.status;
    if (r.status === 'PENDENTE') st += ' · libera às ' + hora(r.expiraEm);
    var podeCancelar = r.status === 'PAGO' || r.status === 'PENDENTE';
    return '<article class="item ' + esc(r.status) + '">' +
      '<div class="item-top"><span class="h">' + esc(r.horario) + '</span><span class="n">' + esc(r.nome) + '</span></div>' +
      '<div class="svcn">' + esc(r.servico) + '</div>' +
      '<span class="st ' + esc(r.status) + '">' + esc(st) + '</span>' + etiqueta(r) +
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

  // ---------- Lembrar clientes do dia escolhido ----------
  // Ao tocar, o WhatsApp abre e esta página vai pro fundo. Por isso a marcação fica guardada no
  // celular (lembSalvando) até a planilha confirmar; se a internet cair, tenta de novo depois.
  var KEY_LEMB = 'nobre-barbeiro-lembrados';
  var lembSalvando = {}, lembFeito = {}, lembEnviando = {};
  try { lembSalvando = JSON.parse(localStorage.getItem(KEY_LEMB)) || {}; } catch (e) { }
  function guardarLemb() { try { localStorage.setItem(KEY_LEMB, JSON.stringify(lembSalvando)); } catch (e) { } }

  // Quantos dias faltam pra '22/12', pelo relógio do servidor, no horário de Fortaleza (UTC-3).
  // 0 = hoje, 1 = amanhã, negativo = já passou.
  function diasAte(dia) {
    var p = dia.split('/'), agora = Date.now() + dados.relogio - 3 * 3600000;
    return Date.UTC(ANO, Number(p[1]) - 1, Number(p[0])) / 86400000 - Math.floor(agora / 86400000);
  }
  // Recebe os horários do cliente no dia: um (mensagem normal) ou mais (uma mensagem só com todos)
  function linkLembrete(g) {   // whats já vem da planilha com o 55 na frente
    var r = g[0], n = diasAte(r.dia), quando = n === 1 ? 'amanhã, ' : n === 0 ? 'hoje, ' : 'no dia ', msg;
    if (g.length === 1) msg = 'Oi, ' + r.nome + '! Lembrando do seu horário ' + quando + r.dia + ' às ' + r.horario + ', na Nobre Barber (' + r.servico + '). Qualquer coisa é só chamar aqui!';
    else {
      var nomes = varios(g), horas = g.map(function (x) { return 'às ' + x.horario + ' (' + (nomes ? x.nome + ', ' : '') + x.servico + ')'; });
      msg = 'Oi, ' + r.nome + '! Lembrando dos seus ' + g.length + ' horários ' + quando + r.dia + ', na Nobre Barber: ' + horas.slice(0, -1).join(', ') + ' e ' + horas[horas.length - 1] + '. Qualquer coisa é só chamar aqui!';
    }
    return 'https://wa.me/' + encodeURIComponent(r.whats) + '?text=' + encodeURIComponent(msg);
  }
  function renderLembretes() {
    if (!dados || !$('lembrarTitulo')) return;
    var dia = diaSel, n0 = diasAte(dia);
    $('lembrar').hidden = n0 < 0;   // dia que já passou não tem lembrete
    if (n0 < 0) return;
    var lista = dados.reservas.filter(function (r) { return r.dia === dia && r.status === 'PAGO'; })
      .sort(porHora)
      .reduce(function (grupos, r) {   // mesmo WhatsApp no mesmo dia = um grupo = uma mensagem
        var g = grupos.filter(function (x) { return zap(r) && zap(x[0]) === zap(r); })[0];
        if (g) g.push(r); else grupos.push([r]);
        return grupos;
      }, []);
    function marcado(g) { return g.every(function (r) { return r.lembrado || lembFeito[r.id] || lembSalvando[r.id]; }); }
    var n = lista.filter(marcado).length;
    $('lembrarTitulo').textContent = 'Lembrar clientes do dia ' + dia + (n0 === 1 ? ' (amanhã)' : n0 === 0 ? ' (hoje)' : '');
    $('lembrar').classList.toggle('falta', n < lista.length);
    $('lembrarResumo').textContent = lista.length ? n + ' de ' + lista.length + (lista.length === 1 ? ' lembrado' : ' lembrados') : 'Nenhum cliente ainda';
    $('lembrarLista').innerHTML = lista.map(function (g) {
      var ok = marcado(g), salvando = g.some(function (r) { return lembSalvando[r.id]; });
      return '<div class="lemb-item">' + g.map(function (r) {
        return '<div class="item-top"><span class="h">' + esc(r.horario) + '</span><span class="n">' + esc(r.nome) + '</span></div>' +
          '<div class="svcn">' + esc(r.servico) + '</div>';
      }).join('') +
        (ok ? '<span class="lemb-ok">✓ Lembrado' + (salvando ? ' (salvando…)' : '') + '</span>' : '') +
        '<a class="btn ' + (ok ? 'ghost' : 'wa') + '" href="' + linkLembrete(g) + '" target="_blank" rel="noopener" data-lembrar="' + esc(g.map(function (r) { return r.id; }).join(',')) + '">' + (ok ? 'Enviar de novo' : 'Lembrar no WhatsApp') + '</a></div>';
    }).join('') || '<p class="vazio">Ninguém com sinal pago nesse dia.</p>';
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
    var ids = a.dataset.lembrar.split(',');   // um ou mais horários na mesma mensagem
    ids.forEach(function (id) { lembSalvando[id] = true; });
    guardarLemb(); ids.forEach(salvarLembrado);
    setTimeout(renderLembretes, 300);   // espera o link abrir antes de redesenhar
  });

  // ---------- Ações ----------
  $('dias').addEventListener('click', function (e) {
    var b = e.target.closest('.day'); if (!b) return;
    diaSel = b.dataset.dia; render();
  });
  $('recarregar').addEventListener('click', function () { carregar(false); });

  // Etiqueta "2 horários": abre e fecha
  $('lista').addEventListener('click', function (e) {
    var t = e.target.closest('[data-dois]'); if (!t) return;
    var id = t.dataset.dois, abre = !etiquetaAberta[id];
    etiquetaAberta[id] = abre; t.setAttribute('aria-expanded', abre); t.nextElementSibling.hidden = !abre;
  });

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
