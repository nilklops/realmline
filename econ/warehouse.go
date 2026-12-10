package econ

// Warehouse deposits (deposit = true) or withdraws n crystals between p and
// p's own team warehouse at nowMs (GDD §4.2). The warehouse is per team and
// sits at the team's base: p must be alive and within warehouse_range_m (3D,
// feet to the ground point) of its own base or of its warehouse building
// (AtWarehouse); there is no remote access. The team stock is capped at warehouse_cap. A withdrawal takes at
// most warehouse_transfer_max, at most once per
// warehouse_transfer_interval_ms per player, and may not raise Held over
// personal_crystal_cap. Deposits have no rate limit. Replaying reqID returns
// the first result and changes nothing.
func (l *Ledger) Warehouse(reqID string, p *Player, n int, deposit bool, nowMs int64) error {
	return l.Once(p.ID, reqID, func() error {
		switch {
		case n <= 0:
			return ErrAmount
		case !p.Alive:
			return ErrDead
		case p.Team < 0 || p.Team > 1:
			return ErrTeam
		}
		if !l.AtWarehouse(p.Team, p.X, p.Y, p.Z) {
			return ErrRange
		}
		if deposit {
			switch {
			case n > p.Held:
				return ErrNotEnough
			case l.stock[p.Team]+n > l.cfg.WarehouseCap:
				return ErrCap
			}
			p.Held -= n
			l.stock[p.Team] += n
			return nil
		}
		switch {
		case n > l.cfg.WarehouseTransferMax:
			return ErrAmount
		case nowMs < p.WithdrawReadyMs:
			return ErrCooldown
		case n > l.stock[p.Team]:
			return ErrNotEnough
		case p.Held+n > l.cfg.PersonalCrystalCap:
			return ErrCap
		}
		l.stock[p.Team] -= n
		p.Held += n
		p.WithdrawReadyMs = nowMs + int64(l.cfg.WarehouseTransferIntervalMS)
		return nil
	})
}
