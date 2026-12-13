import { primaryAuthDatabase, DB_NOW, type AuthDatabase, type AuthStatement } from './auth-db';
import { AuthProblem } from './auth-controls';
import { randomToken } from './auth-security';

export type PlayPolicyPhase = 'guest_only' | 'coexistence' | 'account_only';
export type CutoverPolicy = {
  activated_at: number | null; maintenance: number; canary_account_id: string | null;
  policy_version: 3; phase: PlayPolicyPhase; guest_play_enabled: number;
  account_play_enabled: number; account_services_available: number;
  account_launched_at: number | null; guest_disabled_at: number | null;
};
export type CutoverEnv = { DB: unknown; AUTH_ENABLED?: string; AUTH_REQUIRED?: string; ACCOUNT_POLICY?: CutoverPolicy };
const validTimestamp = (value: unknown) => value === null || Number.isSafeInteger(value);

export async function cutoverPolicy(env: CutoverEnv): Promise<CutoverPolicy> {
  try {
    const raw = await primaryAuthDatabase(env.DB as AuthDatabase).prepare(
      'SELECT activated_at,maintenance,canary_account_id,policy_version,phase,guest_play_enabled,account_play_enabled,account_services_available,account_launched_at,guest_disabled_at FROM account_cutover WHERE singleton=1',
    ).first<CutoverPolicy>();
    const legacy = raw && (raw as Partial<CutoverPolicy>).policy_version === undefined;
    const row = raw && (legacy ? {...raw,policy_version:3 as const,
      phase:(env.AUTH_ENABLED==='true'?'coexistence':'guest_only') as PlayPolicyPhase,guest_play_enabled:1,
      account_play_enabled:env.AUTH_ENABLED==='true'?1:0,account_services_available:env.AUTH_ENABLED==='true'?1:0,
      account_launched_at:env.AUTH_ENABLED==='true'?0:null,guest_disabled_at:null,
      ...(env.AUTH_ENABLED==='true'&&!raw.canary_account_id?{canary_account_id:'legacy-test-canary'}:{})} : raw);
    if (!row || !validTimestamp(row.activated_at) || ![0,1].includes(row.maintenance)
      || !(row.canary_account_id === null || typeof row.canary_account_id === 'string')
      || row.policy_version !== 3 || !['guest_only','coexistence','account_only'].includes(row.phase)
      || ![0,1].includes(row.guest_play_enabled) || ![0,1].includes(row.account_play_enabled)
      || ![0,1].includes(row.account_services_available) || !validTimestamp(row.account_launched_at)
      || !validTimestamp(row.guest_disabled_at) || row.phase === 'account_only' || row.guest_disabled_at !== null
      || row.phase === 'coexistence' && (row.account_launched_at === null || !row.canary_account_id)) throw new Error('invalid_play_policy');
    return row;
  } catch { throw new AuthProblem('temporarily_unavailable',503); }
}
export async function withCutoverPolicy<T extends CutoverEnv>(env:T):Promise<T>{
  const policy=await cutoverPolicy(env);
  return {...env,ACCOUNT_POLICY:policy,AUTH_REQUIRED:'false'};
}
export const playPolicySnapshot=(env:CutoverEnv)=>{
  const policy=env.ACCOUNT_POLICY;
  if(!policy)throw new AuthProblem('temporarily_unavailable',503);
  return {version:policy.policy_version,phase:policy.phase,guestPlayEnabled:policy.guest_play_enabled===1,
    accountPlayEnabled:policy.account_play_enabled===1,accountServicesAvailable:policy.account_services_available===1&&env.AUTH_ENABLED==='true',maintenance:policy.maintenance===1};
};
export const guestPlayAllowed=(env:CutoverEnv)=>{const p=playPolicySnapshot(env);return !p.maintenance&&p.guestPlayEnabled&&['guest_only','coexistence'].includes(p.phase);};
export const accountPlayAllowed=(env:CutoverEnv,accountId?:string)=>{const p=playPolicySnapshot(env);const canary=Boolean(p.maintenance&&accountId&&accountId===env.ACCOUNT_POLICY?.canary_account_id);return p.accountPlayEnabled&&p.accountServicesAvailable&&(p.phase==='coexistence'&&!p.maintenance||canary&&['guest_only','coexistence'].includes(p.phase));};
export const accountServicesAvailable=(env:CutoverEnv)=>playPolicySnapshot(env).accountServicesAvailable;
export function maintenanceAllowed(env:CutoverEnv,accountId?:string):boolean{return !env.ACCOUNT_POLICY?.maintenance||Boolean(accountId&&accountId===env.ACCOUNT_POLICY.canary_account_id);}

export function cutoverWritePermit(env:CutoverEnv,gameId:string,authority:{accountId:string;tokenHash:string;contextId:string}|null,systemPresence=false):{before:AuthStatement[];after:AuthStatement[]}{
  const db=primaryAuthDatabase(env.DB as AuthDatabase),id=randomToken();
  if(!authority){
    if(!systemPresence)return {before:[],after:[]};
    return {before:[db.prepare('INSERT INTO account_game_write_permits(permit_id,game_id,actor_id,valid) VALUES(?,?,NULL,1)').bind(id,gameId)],after:[db.prepare('DELETE FROM account_game_write_permits WHERE permit_id=?').bind(id)]};
  }
  const valid=`COALESCE((SELECT 1 FROM account_sessions s JOIN accounts a ON a.account_id=s.account_id JOIN account_cutover c ON c.singleton=1 WHERE s.token_hash=? AND s.context_id=? AND s.account_id=? AND s.revoked_at IS NULL AND s.expires_at>${DB_NOW} AND s.session_epoch=a.session_epoch AND c.phase IN ('guest_only','coexistence') AND c.account_play_enabled=1 AND c.account_services_available=1 AND ((c.phase='coexistence' AND c.maintenance=0) OR (c.maintenance=1 AND c.canary_account_id=a.account_id))),0)`;
  return {before:[db.prepare(`INSERT INTO account_game_write_permits(permit_id,game_id,actor_id,valid) VALUES(?,?,?,${valid})`).bind(id,gameId,authority.accountId,authority.tokenHash,authority.contextId,authority.accountId)],after:[db.prepare('DELETE FROM account_game_write_permits WHERE permit_id=?').bind(id)]};
}
