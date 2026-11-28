// Only v2 managed sessions use this finite guard deadline; real time is activityStartedAt.
export const ACTIVITY_HOLD_UNTIL=4102444800000;
export const activityFinishPlan=({startedAt,extraMinutes,at})=>{
  const extra=Math.max(0,Number(extraMinutes)||0)*60000;
  const used=Math.max(0,at-startedAt-60*60000);
  const remainingMs=Math.max(0,extra-used);
  return {remainingMs,endAt:at+(remainingMs||5*60000)};
};
export const managedActivity=d=>d?.status==='on_break'&&d.breakType==='activity'&&d.activityManaged===true;
export const activityDisplayDeadline=d=>managedActivity(d)?(d.activityStartedAt?Number(d.activityStartedAt)+60*60000+Number(d.activityExtraMinutes||0)*60000:null):d?.breakEndTime;

export const breakGraceMs=d=>d?.breakType==='activity_return'?0:10000;
export const activityCooldownExempt=(u,deskId)=>u?.lastBreakSession?.activityCooldownExempt===true&&u.lastBreakSession.status==='returned'&&Number(u.lastBreakSession.deskId)===Number(deskId)&&Number(u.lastActiveTime)===Number(u.lastBreakSession.returnedAt);
