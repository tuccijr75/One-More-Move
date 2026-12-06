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
  
  const config = typeof module !== "undefined" && module.exports ? require("./config.js") : OMMConfig;
  const { WALL_MAX } = config;
  const { inBounds, manhattan, shortestPathDist } = grid;
  const validTile = p => p != null && Number.isInteger(p.x) && Number.isInteger(p.y) && inBounds(p.x,p.y);
  const same = (a,b) => !!a && !!b && samePosition(a,b);
  const tile = p => ({x:p.x,y:p.y});
  const keySet = enemies => new Set(enemies.map(posKey));
  function boardLegal(game,walls) {
    if(walls.size>WALL_MAX || walls.has(posKey(game.player))) return false;
    const reachable=reachableTilesFrom(game.player,walls);
    // All free floor remains connected; no newly enclosed pockets.
    return reachable.size===GRID_SIZE*GRID_SIZE-walls.size &&
      (!game.portal || reachable.has(posKey(game.portal))) &&
      game.enemies.every(e=>reachable.has(posKey(e)));
  }
  function openTile(game,p,occupied,excluded=[]) {
    return validTile(p) && !game.walls.has(posKey(p)) && !occupied.has(posKey(p)) &&
      !excluded.some(e=>same(p,e));
  }
  function relocate(e,p) {return {...e,...tile(p),intent:null,intentLock:0};}
  function planActivation(game,run,index,target={}) {
    if(!game || !run || game.seedMode!=="ASCENSION" || game.weekly ||
      run.mode!=="ASCENSION" || game.runId!==run.runId || run.catalogVersion!==CATALOG_VERSION ||
      game.gameOver || game.inputLocked || game.phaseArmed || game.wallIgnoreArmed || game.freezeNext || game.holdSpace)
      return fail("UNAVAILABLE");
    if(!Number.isInteger(index)||index<0||index>2||!Array.isArray(run.slots)) return fail("SLOT");
    const current=syncStage(run,game.stage);
    if(!current) return fail("STAGE");
    const slot=current.slots[index], item=getItem(slot?.id);
    if(!item || !Number.isSafeInteger(slot.remaining)||slot.remaining<1||slot.remaining>item.uses) return fail("NO_CHARGE");
    if((index===0)!==(item.kind==="equipment")) return fail("SLOT");
    if(!target || typeof target!=="object") return fail("TARGET");
    if(item.effect==="dominion") return planDominion(game,current,target.direction);
    const occupied=keySet(game.enemies),patch={};
    let anchor=current.anchor,snare=current.snare,consume=true,turn="enemy";
    const free=p=>openTile(game,p,occupied,[game.player,game.portal,snare,anchor?.position]);
    const wallTarget=p=>validTile(p)&&game.walls.has(posKey(p))&&!same(p,game.player)&&!occupied.has(posKey(p));
    switch(item.effect) {
      case "demolition":
        if(!wallTarget(target.position)) return fail("TARGET");
        patch.walls=new Set(game.walls);patch.walls.delete(posKey(target.position));
        break;
      case "barricade":
      case "relocate-wall": {
        if(!free(target.position)) return fail("TARGET");
        const walls=new Set(game.walls);
        if(item.effect==="relocate-wall"){
          if(!wallTarget(target.from)) return fail("TARGET");
          walls.delete(posKey(target.from));
        }
        walls.add(posKey(target.position));
        if(!boardLegal(game,walls)) return fail("REACHABILITY");
        patch.walls=walls;
        break;
      }
      case "snare":
        if(snare || !free(target.position)) return fail("TARGET");
        snare=tile(target.position);
        break;
      case "shockwave": {
        const destinations=new Set(occupied);
        let moved=0;
        // No chain displacement into an original occupied tile.
        patch.enemies=game.enemies.map(e=>{
          if(manhattan(e,game.player)!==1) return {...e};
          const p={x:e.x+(e.x-game.player.x),y:e.y+(e.y-game.player.y)};
          if(!openTile(game,p,destinations,[game.player,game.portal])) return {...e};
          destinations.add(posKey(p));moved++;
          return relocate(e,p);
        });
        if(!moved) return fail("NO_EFFECT");
        break;
      }
      case "transposition": {
        const e=game.enemies.find(e=>e.id===target.enemyId);
        if(!e||manhattan(e,game.player)!==2||game.walls.has(posKey(e))||
          game.walls.has(posKey(game.player))||same(e,game.portal)) return fail("TARGET");
        patch.player=tile(e);
        patch.enemies=game.enemies.map(other=>other.id===e.id?relocate(other,game.player):{...other});
        break;
      }
      case "portal-shift":
        if(!validTile(game.portal)||occupied.has(posKey(game.portal))||game.walls.has(posKey(game.portal))) return fail("NO_PORTAL");
        patch.player=tile(game.portal);turn="portal";
        break;
      case "anchor":
        if(target.action==="mark") {
          if(anchor||game.walls.has(posKey(game.player))||occupied.has(posKey(game.player))||same(game.player,game.portal)||same(game.player,snare)) return fail("TARGET");
          anchor={position:tile(game.player)};consume=false;turn="none";
        } else if(target.action==="return"){
          if(!anchor||!openTile(game,anchor.position,occupied,[game.player,game.portal])) return fail("TARGET");
          patch.player=tile(anchor.position);anchor=null;
        } else return fail("TARGET");
        break;
      case "relocate-portal": {
        if(!validTile(game.portal)||!free(target.position)) return fail("TARGET");
        const dist=shortestPathDist(game.player,target.position,game.walls);
        if(!Number.isFinite(dist)||dist<3) return fail("REACHABILITY");
        patch.portal=tile(target.position);
        break;
      }
      default: return fail("UNKNOWN_EFFECT");
    }
    const slots=current.slots.map((s,i)=>s?{...s,remaining:s.remaining-(consume&&i===index?1:0)}:null);
    return {ok:true,run:{...current,slots,anchor,snare},patch,turn,
      debit:consume&&item.kind==="consumable"?{rewardId:item.id,quantity:1}:null};
  }
  // After canonical enemy movement and lethal-contact adjudication, before
  // the next enemy planning turn. Never convert a fatal contact into a stun.
  function resolveSnare(run,stage,before,after,player) {
    const current=syncStage(run,stage);
    if(!current||!current.snare||!validTile(player)||same(current.snare,player))
      return {run:current??run,enemies:after,triggered:false};
    const trap=current.snare;
    const entered=after.filter(e=>same(e,trap)&&!same(before.find(b=>b.id===e.id),trap))
      .sort((a,b)=>a.id-b.id)[0];
    if(!entered) return {run:current,enemies:after,triggered:false};
    return {run:{...current,snare:null},enemies:after.map(e=>e.id===entered.id?
      {...e,stunned:Math.max(e.stunned??0,3),intent:null,intentLock:0}:e),triggered:true};
  }

  return Object.freeze({CATALOG_VERSION,catalog,createRun,syncStage,planDominion,planActivation,resolveSnare});
})();
if (typeof module !== "undefined" && module.exports) module.exports=OMMRewards;
