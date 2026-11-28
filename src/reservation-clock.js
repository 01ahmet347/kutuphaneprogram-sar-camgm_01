// Yalnızca aynı öğrenciye ait, iki tarafta da doğrulanmış rezervasyon gösterilir.
// at: sunucu ile eşitlenmiş epoch milisaniye.
export function reservationSelection(user, desks, at) {
  if (!user?.id || user.activeDeskId) return null;
  const deskId = Number(user.pendingDeskId || 0);
  const deadline = Number(user.pendingDeskDeadline || 0);
  if (!Number.isInteger(deskId) || deskId < 1 || !Number.isFinite(deadline) || deadline <= at) return null;
  const desk = (Array.isArray(desks) ? desks : []).find(d => Number(d.id) === deskId);
  if (!desk || desk.pendingOccupant !== user.id || Number(desk.pendingDeskDeadline) !== deadline || desk.status !== 'available' || desk.occupant) return null;
  return { deskId, deadline };
}
