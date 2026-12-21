(function(){
  var search = document.getElementById('tcbSearch');
  var statusFilter = document.getElementById('tcbStatusFilter');
  var catFilter = document.getElementById('tcbCategoryFilter');
  var resetBtn = document.getElementById('tcbReset');
  var countEl = document.getElementById('tcbCount');
  var noResults = document.getElementById('tcbNoResults');
  var table = document.getElementById('tcbTable');
  if(!table) return;
  var tbody = table.tBodies[0];
  var allRows = Array.prototype.slice.call(tbody.rows);
  var total = allRows.length;

  function applyFilter(){
    var q = (search.value || '').trim().toLowerCase();
    var st = statusFilter.value;
    var ct = catFilter ? catFilter.value : '';
    var shown = 0;
    allRows.forEach(function(row){
      var matchesQ = !q || (row.getAttribute('data-tcid').toLowerCase().indexOf(q) !== -1) ||
                     (row.getAttribute('data-title').toLowerCase().indexOf(q) !== -1);
      var matchesSt = !st || row.getAttribute('data-status') === st;
      var matchesCt = !ct || row.getAttribute('data-cat') === ct;
      var show = matchesQ && matchesSt && matchesCt;
      row.classList.toggle('js-hidden', !show);
      if(show) shown++;
    });
    countEl.textContent = shown + ' / ' + total + ' shown';
    noResults.classList.toggle('js-hidden', shown !== 0);
  }

  search.addEventListener('input', applyFilter);
  statusFilter.addEventListener('change', applyFilter);
  if (catFilter) catFilter.addEventListener('change', applyFilter);
  resetBtn.addEventListener('click', function(){
    search.value = ''; statusFilter.value = ''; if (catFilter) catFilter.value = ''; applyFilter();
  });

  var sortState = { key: null, dir: 1 };
  var headers = Array.prototype.slice.call(table.tHead.rows[0].cells);
  headers.forEach(function(th, colIdx){
    var key = th.getAttribute('data-sort');
    if(!key) return;
    th.addEventListener('click', function(){
      var dir = (sortState.key === key) ? -sortState.dir : 1;
      sortState = { key: key, dir: dir };
      headers.forEach(function(h){ h.querySelectorAll('.sort-arrow').forEach(function(a){ a.remove(); }); });
      var arrow = document.createElement('span');
      arrow.className = 'sort-arrow';
      arrow.textContent = dir === 1 ? '▴' : '▾';
      th.appendChild(arrow);

      var type = th.getAttribute('data-type');
      var rows = Array.prototype.slice.call(tbody.rows);
      rows.sort(function(a, b){
        var av = a.cells[colIdx].getAttribute('data-sort-v');
        var bv = b.cells[colIdx].getAttribute('data-sort-v');
        if(type === 'num'){
          av = parseFloat(av); bv = parseFloat(bv);
          return (av - bv) * dir;
        }
        av = a.cells[colIdx].textContent.trim().toLowerCase();
        bv = b.cells[colIdx].textContent.trim().toLowerCase();
        return av.localeCompare(bv) * dir;
      });
      rows.forEach(function(r){ tbody.appendChild(r); });
    });
  });

  applyFilter();
})();
(function(){
  var reset = document.getElementById('tcbReset');
  var table = document.getElementById('tcbTable');
  if (!reset || !table) return;
  var wrap = table.closest('.tb-table-wrap') || table.parentNode;
  var noRes = document.getElementById('tcbNoResults');
  function make(id, label, open){
    var b = document.createElement('button');
    b.type = 'button'; b.id = id; b.textContent = label;
    b.addEventListener('click', function(){
      wrap.hidden = !open;
      if (noRes) noRes.style.display = open ? '' : 'none';
    });
    return b;
  }
  reset.parentNode.insertBefore(make('tcbExpandAll', 'Expand all', true), reset);
  reset.parentNode.insertBefore(make('tcbCollapseAll', 'Collapse all', false), reset);
})();
(function(){
  var modal=document.getElementById("tbModal"); if(!modal) return;
  var $=function(i){return document.getElementById(i)};
  function esc(s){var d=document.createElement("div");d.textContent=s==null?"":s;return d.innerHTML}
  function open(row){
    var d=JSON.parse(row.getAttribute("data-detail"));
    $("tbModalTitle").textContent=d.title;
    $("tbModalGrid").innerHTML=[["Start",d.start],["End",d.end],["Duration",d.duration],["Share of total",d.share]].map(function(x){return "<div class=\"mg\"><div class=\"k\">"+esc(x[0])+"</div><div class=\"v\">"+esc(x[1])+"</div></div>"}).join("");
    $("tbModalBefore").textContent=d.before; $("tbModalAfter").textContent=d.after;
    $("tbModalSteps").innerHTML=d.steps.map(function(s){return "<li>"+esc(s)+"</li>"}).join("");
    $("tbModalNote").textContent=d.note||"";
    modal.classList.remove("js-hidden"); $("tbModalClose").focus();
  }
  function close(){ modal.classList.add("js-hidden"); }
  Array.prototype.forEach.call(document.querySelectorAll(".tb-oh-click"),function(r){
    r.addEventListener("click",function(){open(r)});
    r.addEventListener("keydown",function(e){ if(e.key==="Enter"||e.key===" "){e.preventDefault();open(r)} });
  });
  $("tbModalClose").addEventListener("click",close);
  modal.addEventListener("click",function(e){ if(e.target===modal) close(); });
  document.addEventListener("keydown",function(e){ if(e.key==="Escape") close(); });
})();
(function(){
  var secs=function(){return Array.prototype.slice.call(document.querySelectorAll("details.tb-sec"))};
  var e=document.getElementById("tbExpandAll"), c=document.getElementById("tbCollapseAll");
  if(e) e.addEventListener("click",function(){secs().forEach(function(d){d.open=true})});
  if(c) c.addEventListener("click",function(){secs().forEach(function(d){d.open=false})});
})();
