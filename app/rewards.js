"use strict";

/* Ascension reward domain. No I/O, account authority or ranked integration. */
const OMMRewards = (() => {
  const grid = typeof module !== "undefined" && module.exports ? require("./grid.js") : OMMGrid;
  const { GRID_SIZE, posKey, reachableTilesFrom, samePosition } = grid;
  const CATALOG_VERSION = 1;
  const definitions = [
    ["demolition","Demolition","consumable",200,1,"demolition"],
    ["barricade","Barricade","consumable",200,1,"barricade"],
    ["snare","Snare","consumable",300,1,"snare"],
    ["shockwave","Shockwave","consumable",350,1,"shockwave"],
    ["transposition","Transposition","consumable",500,1,"transposition"],
    ["portal-shift","Portal Shift","consumable",1000,1,"portal-shift"],
    ["architect-gauntlet","Architect's Gauntlet","equipment",2500,3,"relocate-wall"],
    ["repulsion-core","Repulsion Core","equipment",3000,2,"shockwave"],
    ["spatial-anchor","Spatial Anchor","equipment",4500,1,"anchor"],
    ["rift-manipulator","Rift Manipulator","equipment",7500,1,"relocate-portal"],
    ["dominion-core","Dominion Core","equipment",10000,1,"dominion"]
  ];
  const catalog = Object.freeze(Object.fromEntries(definitions.map(([id,name,kind,price,uses,effect]) =>
    [id,Object.freeze({id,name,kind,price,uses,effect})])));
  const fail = reason => ({ok:false,reason});
  const getItem = id => typeof id === "string" && Object.hasOwn(catalog,id) ? catalog[id] : null;
  const portalEffect = effect => effect === "portal-shift" || effect === "relocate-portal";
  function createRun({mode,runId,loadout,inventory} = {}) {
    if (mode !== "ASCENSION" || !Number.isSafeInteger(runId) || runId < 1) return fail("MODE_OR_RUN");
    if (!loadout || !inventory || !Array.isArray(loadout.consumables) || loadout.consumables.length > 2) return fail("LOADOUT");
    const equipment = loadout.equipment == null ? null : getItem(loadout.equipment);
    if (loadout.equipment != null && equipment?.kind !== "equipment") return fail("LOADOUT");
    const consumables = Array.from(loadout.consumables,getItem);
    if (consumables.some(item=>item?.kind !== "consumable")) return fail("LOADOUT");
    const items = [equipment,...consumables].filter(Boolean);
    const effects = items.map(item=>item.effect);
    if (new Set(effects).size !== effects.length || effects.filter(portalEffect).length > 1) return fail("DUPLICATE_EFFECT");
    for (const item of items) {
      if (!Object.hasOwn(inventory,item.id) || !Number.isSafeInteger(inventory[item.id]) || inventory[item.id] < 1)
        return fail("NOT_OWNED");
    }
    const slots = [equipment,...consumables];
    while (slots.length < 3) slots.push(null);
    return {ok:true,run:{mode,runId,catalogVersion:CATALOG_VERSION,stage:null,
      slots:slots.map(item=>item ? {id:item.id,remaining:item.uses}:null),anchor:null,snare:null}};
  }
  function syncStage(run,stage) {
    if (!Number.isSafeInteger(stage) || stage < 1 || (run.stage != null && stage < run.stage)) return null;
    return run.stage === stage ? run : {...run,stage,anchor:null,snare:null};
  }
  const directions = Object.freeze({north:[0,-1],south:[0,1],west:[-1,0],east:[1,0]});
  function formation(game,direction) {
    if (!Object.hasOwn(directions,direction) || !game.enemies.length) return null;
    const [dx,dy] = directions[direction];
    const reachable = reachableTilesFrom(game.player,game.walls);
    const candidates=[];
    for (let y=0;y<GRID_SIZE;y++) for (let x=0;x<GRID_SIZE;x++) {
      const p={x,y},rx=x-game.player.x,ry=y-game.player.y;
      const depth=-(rx*dx+ry*dy), lateral=Math.abs(rx*dy-ry*dx);
      if (depth<2 || !reachable.has(posKey(p)) || game.walls.has(posKey(p)) ||
          (game.portal && samePosition(p,game.portal))) continue;
      candidates.push({p,depth,lateral});
    }
    candidates.sort((a,b)=>a.lateral-b.lateral||a.depth-b.depth||a.p.y-b.p.y||a.p.x-b.p.x);
    if(candidates.length<game.enemies.length) return null;
    const sorted=[...game.enemies].sort((a,b)=>a.id-b.id);
    if (new Set(sorted.map(e=>e.id)).size!==sorted.length || sorted.some(e=>!Number.isSafeInteger(e.id))) return null;
    const assigned=new Map(sorted.map((e,i)=>[e.id,candidates[i].p]));
    if (game.enemies.every(e=>samePosition(e,assigned.get(e.id)))) return null;
    return game.enemies.map(e=>({...e,...assigned.get(e.id),intent:null,intentLock:0}));
  }
  // Pure plan, never a debit or direct engine action. Requires caller-owned
  // trusted run state, serial execution and normal enemy turn resolution.
  function planDominion(game,run,direction) {
    if (!game || !run || game.seedMode !== "ASCENSION" || game.weekly ||
        run.mode !== "ASCENSION" || game.runId !== run.runId ||
        run.catalogVersion !== CATALOG_VERSION || game.gameOver || game.inputLocked ||
        game.phaseArmed || game.wallIgnoreArmed || game.freezeNext || game.holdSpace)
      return fail("UNAVAILABLE");
    const current=syncStage(run,game.stage);
    if (!current) return fail("STAGE");
    const slot=current.slots?.[0];
    if(slot?.id!=="dominion-core" || slot.remaining!==1) return fail("NO_CHARGE");
    const enemies=formation(game,direction);
    if(!enemies) return fail("FORMATION");
    return {ok:true,run:{...current,slots:current.slots.map((s,i)=>s?{...s,remaining:i===0?0:s.remaining}:null)},
      patch:{enemies},turn:"enemy",debit:null};
  }
  return Object.freeze({CATALOG_VERSION,catalog,createRun,syncStage,planDominion});
})();
if (typeof module !== "undefined" && module.exports) module.exports=OMMRewards;
