// Presentation only: existing desk status and QR data are untouched.
export function isActivityPhase(desk, at=Date.now()) {
  if(desk?.status==='on_break'&&desk.breakType==='activity'&&desk.activityManaged===true){
    const elapsed=at-Number(desk.activityStartedAt||at),extra=Number(desk.activityExtraMinutes||0)*60000;
    return !(extra>0&&elapsed>=3600000&&elapsed<3600000+extra);
  }
  return desk?.status === 'on_break' && desk.breakType === 'activity' &&
    Number(desk.breakStartedAt || 0) > 0 && at < Number(desk.breakStartedAt) + 60 * 60000;
}
export function deskDisplayStatus(desk, at=Date.now()) {
  if (isActivityPhase(desk, at)) return 'FAALİYETTE';
  if (desk?.status === 'on_break') return desk.breakType==='activity_return'?'DÖNÜŞ BEKLENİYOR':'MOLADA';
  return desk?.status || 'available';
}
