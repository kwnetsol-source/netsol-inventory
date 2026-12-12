/* NETSOL Inventory - Supabase JS v2 browser client */
(() => {
  const $ = id => document.getElementById(id);
  const cfgKey = "netsol_supabase_config";
  let supabase = null, currentUser = null, currentProfile = null;
  let products = [], transactions = [], users = [];
  const fmt = n => Number(n || 0).toLocaleString(undefined,{maximumFractionDigits:3});
  const money = n => "KWD " + Number(n || 0).toFixed(3);
  const esc = s => String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const toast = (msg,error=false) => { const el=$("toast"); el.textContent=msg; el.className="toast show"+(error?" error":""); clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.className="toast",3500); };
  const fail = (err, fallback="Something went wrong") => { console.error(err); toast(err?.message || fallback,true); };
  const isAdmin = () => currentProfile?.role === "admin";
  const statusOf = p => Number(p.quantity) <= 0 ? "Out of Stock" : Number(p.quantity) <= Number(p.min_stock) ? "Low Stock" : "In Stock";
  const dateText = d => d ? new Date(d).toLocaleString() : "—";
  const config = () => { try{return JSON.parse(localStorage.getItem(cfgKey)||"{}")}catch{return {}} };

  function showScreen(id){["setup-screen","auth-screen","app-shell"].forEach(x=>$(x).classList.toggle("hidden",x!==id));}
  async function connect(url,key){
    if(!url || !key) throw new Error("Enter both Supabase project URL and anon/publishable key.");
    const normalized=url.trim().replace(/\/+$/,"");
    if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(normalized)) throw new Error("Enter a valid Supabase project URL.");
    supabase=window.supabase.createClient(normalized,key.trim(),{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});
    const {data,error}=await supabase.auth.getSession(); if(error) throw error;
    localStorage.setItem(cfgKey,JSON.stringify({url:normalized,key:key.trim()}));
    if(data.session) await initialize(data.session.user); else showScreen("auth-screen");
  }
  async function initialize(user){
    currentUser=user;
    const {data:profile,error}=await supabase.from("profiles").select("id,email,full_name,role,is_active").eq("id",user.id).single();
    if(error) throw new Error("Profile not found. Ask your administrator to create/approve your profile. ("+error.message+")");
    if(!profile.is_active) { await supabase.auth.signOut(); throw new Error("Your account is disabled. Contact your administrator."); }
    currentProfile=profile;
    $("user-name").textContent=profile.full_name || profile.email || "NETSOL User";
    $("user-role").textContent=profile.role.toUpperCase();
    $("user-avatar").textContent=(profile.full_name||profile.email||"N").charAt(0).toUpperCase();
    document.querySelectorAll(".admin-only").forEach(el=>el.classList.toggle("hidden",!isAdmin()));
    showScreen("app-shell"); $("today-label").textContent=new Date().toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"short",year:"numeric"});
    await refreshAll();
  }
  async function refreshAll(){
    try{
      const [p,t]=await Promise.all([
        supabase.from("products").select("*").order("created_at",{ascending:false}),
        supabase.from("stock_transactions").select("id,product_id,transaction_type,quantity,from_location,to_location,reference_no,notes,created_at,created_by,products(product_name,ref_id),profiles(full_name,email)").order("created_at",{ascending:false}).limit(500)
      ]);
      if(p.error) throw p.error; if(t.error) throw t.error;
      products=p.data||[]; transactions=t.data||[];
      renderDashboard(); renderProducts(); renderTransactions(); renderReports(); populateFilters(); populateStockProducts();
      if(isAdmin()) await loadUsers();
    }catch(e){fail(e,"Could not load inventory data");}
  }
  function renderDashboard(){
    const totalQty=products.reduce((a,p)=>a+Number(p.quantity),0);
    const cost=products.reduce((a,p)=>a+Number(p.quantity)*Number(p.unit_cost),0);
    const sell=products.reduce((a,p)=>a+Number(p.quantity)*Number(p.selling_price),0);
    const low=products.filter(p=>statusOf(p)==="Low Stock").length, out=products.filter(p=>statusOf(p)==="Out of Stock").length, good=products.length-low-out;
    $("stat-products").textContent=fmt(products.length); $("stat-qty").textContent=fmt(totalQty); $("stat-cost").textContent=money(cost); $("stat-selling").textContent=money(sell);
    $("health-in").textContent=good; $("health-low").textContent=low; $("health-out").textContent=out;
    const pct=n=>products.length?`${n/products.length*100}%`:"0%";
    $("bar-in").style.width=pct(good); $("bar-low").style.width=pct(low); $("bar-out").style.width=pct(out);
    $("recent-activity").innerHTML=transactions.slice(0,7).map(t=>`<tr><td>${esc(dateText(t.created_at))}</td><td>${esc(t.products?.product_name||"Deleted product")}</td><td>${typePill(t.transaction_type)}</td><td>${fmt(t.quantity)}</td><td>${esc(t.reference_no||"—")}</td><td>${esc(t.profiles?.full_name||t.profiles?.email||"—")}</td></tr>`).join("")||emptyRow(6,"No stock activity recorded yet.");
  }
  function typePill(type){let c=type==="STOCK_IN"?"type-in":type==="STOCK_OUT"?"type-out":type==="TRANSFER"?"type-transfer":"type-adjustment";return `<span class="type-pill ${c}">${esc(type.replace("_"," "))}</span>`;}
  function statusPill(p){let s=statusOf(p),c=s==="In Stock"?"status-in":s==="Low Stock"?"status-low":"status-out";return `<span class="status-pill ${c}">${s}</span>`;}
  function emptyRow(n,msg){return `<tr><td colspan="${n}" class="empty">${esc(msg)}</td></tr>`;}
  function renderProducts(){
    const q=$("product-search").value.trim().toLocaleLowerCase();
    const sys=$("filter-system").value,loc=$("filter-location").value,maker=$("filter-manufacturer").value,st=$("filter-status").value;
    const searchableFields=p=>[p.ref_id,p.product_name,p.part_number,p.location,p.system_name,p.manufacturer];
    const list=products.filter(p=>
      (!q||searchableFields(p).some(v=>String(v??"").trim().toLocaleLowerCase().includes(q))) &&
      (!sys||p.system_name===sys) && (!loc||p.location===loc) &&
      (!maker||p.manufacturer===maker) && (!st||statusOf(p)===st)
    );
    $("product-count").textContent=`${list.length} of ${products.length} products`;
    $("products-body").innerHTML=list.map(p=>`<tr><td><b>${esc(p.ref_id)}</b></td><td>${esc(p.product_name)}</td><td>${esc(p.part_number||"—")}</td><td>${esc(p.location||"—")}</td><td>${esc(p.system_name||"—")}</td><td>${esc(p.manufacturer||"—")}</td><td><b>${fmt(p.quantity)}</b></td><td>${statusPill(p)}</td><td>${money(p.unit_cost)}</td><td>${money(p.selling_price)}</td><td><div class="row-actions"><button data-view="${p.id}">View</button>${isAdmin()?`<button data-edit="${p.id}">Edit</button><button data-delete="${p.id}">Del</button>`:""}</div></td></tr>`).join("")||emptyRow(11,"No products match your search.");
  }
  function renderTransactions(){
    const q=$("transaction-search").value.toLowerCase(),type=$("transaction-type").value;
    const list=transactions.filter(t=>(!type||t.transaction_type===type)&&(!q||[t.products?.product_name,t.products?.ref_id,t.reference_no,t.notes].some(v=>String(v||"").toLowerCase().includes(q))));
    $("transactions-body").innerHTML=list.map(t=>`<tr><td>${esc(dateText(t.created_at))}</td><td>${esc(t.products?.product_name||"Deleted product")}</td><td>${typePill(t.transaction_type)}</td><td>${fmt(t.quantity)}</td><td>${esc([t.from_location,t.to_location].filter(Boolean).join(" → ")||"—")}</td><td>${esc(t.reference_no||"—")}</td><td>${esc(t.notes||"—")}</td><td>${esc(t.profiles?.full_name||t.profiles?.email||"—")}</td></tr>`).join("")||emptyRow(8,"No matching stock movements.");
  }
  function renderReports(){
    const low=products.filter(p=>statusOf(p)==="Low Stock"),out=products.filter(p=>statusOf(p)==="Out of Stock");
    $("report-low").textContent=low.length;$("report-out").textContent=out.length;
    $("report-makers").textContent=new Set(products.map(p=>p.manufacturer).filter(Boolean)).size;
    $("report-locations").textContent=new Set(products.map(p=>p.location).filter(Boolean)).size;
    $("low-stock-body").innerHTML=low.map(p=>`<tr><td>${esc(p.product_name)}</td><td>${esc(p.location||"—")}</td><td>${fmt(p.quantity)}</td><td>${fmt(p.min_stock)}</td></tr>`).join("")||emptyRow(4,"No low stock products.");
    $("out-stock-body").innerHTML=out.map(p=>`<tr><td>${esc(p.product_name)}</td><td>${esc(p.part_number||"—")}</td><td>${esc(p.location||"—")}</td></tr>`).join("")||emptyRow(3,"No out of stock products.");
  }
  function populateFilters(){
    const fill=(id,values,label)=>{const el=$(id),old=el.value;el.innerHTML=`<option value="">${label}</option>`+[...new Set(values.filter(Boolean))].sort().map(v=>`<option value="${esc(v)}">${esc(v)}</option>`).join("");el.value=old;};
    fill("filter-system",products.map(p=>p.system_name),"All systems");
    fill("filter-location",products.map(p=>p.location),"All locations");
    fill("filter-manufacturer",products.map(p=>p.manufacturer),"All manufacturers");
  }
function populateStockProducts() {
  const search = $("stock-product-search").value.trim().toLowerCase();

  const filteredProducts = products.filter(p => {
    const refID = String(p.ref_id || "").toLowerCase();
    const productName = String(p.product_name || "").toLowerCase();

    return refID.includes(search) || productName.includes(search);
  });

  $("s-product").innerHTML =
    '<option value="">Select product</option>' +
    filteredProducts.map(p =>
      `<option value="${p.id}">
        ${esc(p.ref_id)} — ${esc(p.product_name)}
        (Qty: ${fmt(p.quantity)})
      </option>`
    ).join("");

  if (filteredProducts.length === 0) {
    $("s-product").innerHTML =
      '<option value="">No matching products found</option>';
  }
}
  async function loadUsers(){
    const {data,error}=await supabase.from("profiles").select("id,email,full_name,role,is_active").order("created_at");
    if(error){fail(error);return;}users=data||[];
    $("users-body").innerHTML=users.map(u=>`<tr><td>${esc(u.email)}</td><td>${esc(u.full_name||"—")}</td><td><select data-user-role="${u.id}" ${u.id===currentUser.id?"disabled":""}><option value="staff" ${u.role==="staff"?"selected":""}>Staff</option><option value="admin" ${u.role==="admin"?"selected":""}>Admin</option></select></td><td>${u.is_active?"Active":"Disabled"}</td><td><button class="btn btn-outline btn-small" data-user-toggle="${u.id}" ${u.id===currentUser.id?"disabled":""}>${u.is_active?"Disable":"Enable"}</button></td></tr>`).join("")||emptyRow(5,"No profiles found.");
  }
  function openProduct(p=null){
    $("product-form").reset();$("p-id").value=p?.id||"";$("product-modal-title").textContent=p?"Edit product":"Add product";
    $("p-name").value=p?.product_name||"";$("p-part").value=p?.part_number||"";$("p-maker").value=p?.manufacturer||"";$("p-system").value=p?.system_name||"";$("p-location").value=p?.location||"";
    $("p-qty").value=p?.quantity??0;$("p-min").value=p?.min_stock??0;$("p-cost").value=p?.unit_cost??0;$("p-price").value=p?.selling_price??0;$("p-remarks").value=p?.remarks||"";$("p-notes").value=p?.notes||"";
    $("p-qty").disabled=!!p;$("product-form-hint").textContent=p?"Quantity is managed through stock transactions and cannot be edited here.":"Opening quantity will be recorded as an opening stock transaction.";
    $("product-dialog").showModal();
  }
  async function saveProduct(e){
    e.preventDefault();if(!isAdmin())return toast("Administrator access required.",true);
    const id=$("p-id").value, payload={product_name:$("p-name").value.trim(),part_number:$("p-part").value.trim()||null,manufacturer:$("p-maker").value.trim()||null,system_name:$("p-system").value.trim()||null,location:$("p-location").value.trim()||null,min_stock:Number($("p-min").value),unit_cost:Number($("p-cost").value||0),selling_price:Number($("p-price").value||0),remarks:$("p-remarks").value.trim()||null,notes:$("p-notes").value.trim()||null};
    if(!payload.product_name)return toast("Product name is required.",true);
    try{
      let result, productId=id;
      if(id){result=await supabase.from("products").update(payload).eq("id",id).select().single();}
      else{payload.opening_quantity=Number($("p-qty").value||0);result=await supabase.rpc("create_product_with_opening_stock",{p_product:payload});productId=result.data;}
      if(result.error)throw result.error;
      const image=$("p-image").files[0];
      if(image){const ext=image.name.split(".").pop().toLowerCase();const path=`${productId}/${Date.now()}.${ext}`;const up=await supabase.storage.from("product-images").upload(path,image,{upsert:true,contentType:image.type});if(up.error)throw up.error;const upd=await supabase.from("products").update({image_path:path}).eq("id",productId);if(upd.error)throw upd.error;}
      $("product-dialog").close();toast(id?"Product updated.":"Product created.");await refreshAll();
    }catch(err){fail(err,"Could not save product");}
  }
  async function deleteProduct(id){
    if(!isAdmin()||!confirm("Delete this product? Products with stock history are retained and cannot be deleted."))return;
    const {error}=await supabase.from("products").delete().eq("id",id);if(error)fail(error);else{toast("Product deleted.");await refreshAll();}
  }
  function viewProduct(id){
    const p=products.find(x=>x.id===id);if(!p)return;
    const fields={"Ref ID":p.ref_id,"Product name":p.product_name,"Part number":p.part_number,"Manufacturer":p.manufacturer,"System":p.system_name,"Location":p.location,"Quantity":fmt(p.quantity),"Minimum stock":fmt(p.min_stock),"Status":statusOf(p),"Unit cost":money(p.unit_cost),"Selling price":money(p.selling_price),"Remarks":p.remarks,"Notes":p.notes};
    $("product-detail").innerHTML=Object.entries(fields).map(([k,v])=>`<div class="detail-cell"><small>${esc(k)}</small><b>${esc(v||"—")}</b></div>`).join("");$("detail-dialog").showModal();
  }
function openStock(){
  $("stock-form").reset();

  $("stock-product-search").value = "";

  populateStockProducts();

  $("stock-current").textContent =
    "Select a product to view its current quantity.";

  $("stock-dialog").showModal();
}
$("stock-product-search").addEventListener("input", () => {
  populateStockProducts();
  $("stock-current").textContent =
    "Select a product to view its current quantity.";
});
  async function saveStock(e){
    e.preventDefault();const productId=$("s-product").value,type=$("s-type").value,qty=Number($("s-qty").value);
    if(!productId||!Number.isInteger(qty)||(type==="ADJUSTMENT"?qty<0:qty<1))return toast("Select a product and enter a valid whole-number quantity.",true);
    try{
      const {error}=await supabase.rpc("record_stock_transaction",{p_product_id:productId,p_type:type,p_quantity:qty,p_location:$("s-location").value.trim()||null,p_reference:$("s-reference").value.trim()||null,p_notes:$("s-notes").value.trim()||null});
      if(error)throw error;$("stock-dialog").close();toast("Stock movement recorded.");await refreshAll();
    }catch(err){fail(err,"Stock movement failed");}
  }
  function csvCell(v){const s=String(v??"");return `"${s.replace(/"/g,'""')}"`;}
  function downloadCSV(name,rows){const csv=rows.map(r=>r.map(csvCell).join(",")).join("\r\n");const blob=new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();URL.revokeObjectURL(a.href);}
  function exportProducts(){const cols=["RefID","ProductName","PartNumber","Location","System","Manufacturer","Qty","Inventory","UnitCost","SellingPrice","Remarks","Notes"];downloadCSV("netsol-inventory.csv",[cols,...products.map(p=>[p.ref_id,p.product_name,p.part_number,p.location,p.system_name,p.manufacturer,p.quantity,statusOf(p),p.unit_cost,p.selling_price,p.remarks,p.notes])]);}
  function exportReport(){downloadCSV("netsol-inventory-report.csv",[["RefID","ProductName","PartNumber","Location","System","Manufacturer","Qty","Inventory","UnitCost","SellingPrice","StockValue"],...products.map(p=>[p.ref_id,p.product_name,p.part_number,p.location,p.system_name,p.manufacturer,p.quantity,statusOf(p),p.unit_cost,p.selling_price,p.quantity*p.unit_cost])]);}
  function parseCSV(text){
    const rows=[];let row=[],v="",q=false;
    for(let i=0;i<text.length;i++){const c=text[i],n=text[i+1];if(c==='"'&&q&&n==='"'){v+='"';i++;}else if(c==='"'){q=!q;}else if(c===","&&!q){row.push(v);v="";}else if((c==="\n"||c==="\r")&&!q){if(c==="\r"&&n==="\n")i++;row.push(v);if(row.some(x=>x.trim()))rows.push(row);row=[];v="";}else v+=c;}
    row.push(v);if(row.some(x=>x.trim()))rows.push(row);return rows;
  }
  async function importCSV(file){
    if(!isAdmin())return toast("Administrator access required.",true);
    try{const rows=parseCSV(await file.text());if(rows.length<2)throw new Error("CSV has no product rows.");
      const headers=rows[0].map(x=>x.trim().toLowerCase());const get=(r,...names)=>{const i=headers.findIndex(h=>names.includes(h));return i<0?"":r[i]||"";};
      let count=0;for(const r of rows.slice(1)){const name=get(r,"productname","product_name");if(!name.trim())continue;const payload={product_name:name.trim(),part_number:get(r,"partnumber","part_number")||null,location:get(r,"location")||null,system_name:get(r,"system","system_name")||null,manufacturer:get(r,"manufacturer")||null,min_stock:0,unit_cost:Number(get(r,"unitcost","unit_cost")||0),selling_price:Number(get(r,"sellingprice","selling_price")||0),remarks:get(r,"remarks")||null,notes:get(r,"notes")||null,opening_quantity:Number(get(r,"qty","quantity")||0)};
        const {error}=await supabase.rpc("create_product_with_opening_stock",{p_product:payload});if(error)throw new Error(`Import stopped at row ${count+2}: ${error.message}`);count++;}
      toast(`Imported ${count} products.`);await refreshAll();
    }catch(e){fail(e,"CSV import failed");}finally{$("import-csv").value="";}
  }
  async function changeUserRole(id,role){if(!isAdmin())return;const {error}=await supabase.from("profiles").update({role}).eq("id",id);if(error)fail(error);else{toast("User role updated.");await loadUsers();}}
  async function toggleUser(id){if(!isAdmin())return;const u=users.find(x=>x.id===id);if(!u)return;const {error}=await supabase.from("profiles").update({is_active:!u.is_active}).eq("id",id);if(error)fail(error);else{toast("User access updated.");await loadUsers();}}
  function goPage(page){
    document.querySelectorAll(".page").forEach(p=>p.classList.toggle("active",p.id==="page-"+page));
    document.querySelectorAll(".nav-link").forEach(b=>b.classList.toggle("active",b.dataset.page===page));
    const title={dashboard:"Dashboard",products:"Inventory",transactions:"Stock movements",reports:"Reports",settings:"Administration"}[page]||"Dashboard";
    $("page-title").textContent=title;$("page-kicker").textContent="WORKSPACE / "+title.toUpperCase();$("sidebar").classList.remove("open");
    if(page==="products")renderProducts();if(page==="transactions")renderTransactions();
  }
  document.addEventListener("click",e=>{
    const nav=e.target.closest("[data-page]");if(nav)goPage(nav.dataset.page);
    const link=e.target.closest("[data-page-link]");if(link)goPage(link.dataset.pageLink);
    if(e.target.closest("[data-open-product]"))openProduct();
    if(e.target.closest("[data-open-stock]"))openStock();
    const close=e.target.closest("[data-close]");if(close)$(close.dataset.close).close();
    const view=e.target.closest("[data-view]");if(view)viewProduct(view.dataset.view);
    const edit=e.target.closest("[data-edit]");if(edit)openProduct(products.find(p=>p.id===edit.dataset.edit));
    const del=e.target.closest("[data-delete]");if(del)deleteProduct(del.dataset.delete);
    const toggle=e.target.closest("[data-user-toggle]");if(toggle)toggleUser(toggle.dataset.userToggle);
  });
  $("save-config").addEventListener("click",async()=>{try{await connect($("config-url").value,$("config-key").value);toast("Supabase connected.");}catch(e){fail(e);}});
  $("login-btn").addEventListener("click",async()=>{try{const {data,error}=await supabase.auth.signInWithPassword({email:$("login-email").value.trim(),password:$("login-password").value});if(error)throw error;await initialize(data.user);}catch(e){fail(e,"Login failed");}});
  $("logout-btn").addEventListener("click",async()=>{await supabase.auth.signOut();currentUser=null;currentProfile=null;showScreen("auth-screen");});
  $("change-config").addEventListener("click",()=>{localStorage.removeItem(cfgKey);showScreen("setup-screen");});
  $("product-form").addEventListener("submit",saveProduct);$("stock-form").addEventListener("submit",saveStock);
  $("product-search").addEventListener("input",renderProducts);
  ["filter-system","filter-location","filter-manufacturer","filter-status"].forEach(id=>$(id).addEventListener("change",renderProducts));
  $("reset-filters").addEventListener("click",()=>{
    $("product-search").value="";
    ["filter-system","filter-location","filter-manufacturer","filter-status"].forEach(id=>$(id).value="");
    renderProducts();
  });
  $("transaction-search").addEventListener("input",renderTransactions);$("transaction-type").addEventListener("change",renderTransactions);
  $("export-csv").addEventListener("click",exportProducts);$("report-export").addEventListener("click",exportReport);
  $("import-csv").addEventListener("change",e=>{if(e.target.files[0])importCSV(e.target.files[0]);});
  $("s-product").addEventListener("change",()=>{const p=products.find(x=>x.id===$("s-product").value);$("stock-current").textContent=p?`Current quantity: ${fmt(p.quantity)} · Minimum stock: ${fmt(p.min_stock)}`:"";});
  $("s-type").addEventListener("change",()=>{$("stock-qty-label").firstChild.textContent=$("s-type").value==="ADJUSTMENT"?"Actual quantity *":"Quantity *";$("s-qty").min=($("s-type").value==="ADJUSTMENT"||$("s-type").value==="TRANSFER")?"0":"1";$("s-location-wrap").querySelector("input").placeholder=$("s-type").value==="TRANSFER"?"Required destination location":"Optional location / destination";});
  $("users-body").addEventListener("change",e=>{const id=e.target.dataset.userRole;if(id)changeUserRole(id,e.target.value);});
  $("menu-toggle").addEventListener("click",()=>$("sidebar").classList.toggle("open"));
  document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>$(b.dataset.close).close()));
  (async()=>{
    const c=config();if(!c.url||!c.key){showScreen("setup-screen");return;}
    try{await connect(c.url,c.key);}catch(e){console.error(e);showScreen("auth-screen");toast(e.message,true);}
    if(supabase)supabase.auth.onAuthStateChange((event,session)=>{if(event==="SIGNED_OUT"){showScreen("auth-screen");}else if(event==="SIGNED_IN"&&session?.user&&!currentProfile){setTimeout(()=>initialize(session.user).catch(fail),0);}});
  })();
})();
