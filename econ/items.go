package econ

// Regen is a running heal-over-time slot (one for HP, one for Pw).
type Regen struct {
	ItemID     string
	Amount     int   // per tick
	IntervalMs int64 // between ticks
	NextMs     int64 // next tick due at nowMs >= this
	Left       int   // amount still to deliver
	EndMs      int64 // the last tick's time
}

// Active reports whether the slot still has ticks to deliver.
func (r *Regen) Active() bool { return r.Left > 0 }

// settle delivers every tick due at nowMs and returns the amount.
func (r *Regen) settle(nowMs int64) int {
	got := 0
	for r.Left > 0 && nowMs >= r.NextMs {
		a := min(r.Amount, r.Left)
		got += a
		r.Left -= a
		r.NextMs += r.IntervalMs
	}
	if r.Left <= 0 {
		*r = Regen{}
	}
	return got
}

// ItemEffect is what an accepted UseItem grants. The server applies it to
// combat: Instant is added at once (HP capped at max HP, Pw at max Pw); a
// regen's ticks come from ItemTick. The player is stiff until LockUntilMs.
type ItemEffect struct {
	ItemID         string
	Resource       string // "HP" or "PW" (master items.resource)
	Instant        int    // amount added now (instant items); 0 for regens
	TickAmount     int    // regen: per tick
	TickIntervalMs int    // regen: between ticks (first tick one interval after use)
	Total          int    // whole effect
	EndMs          int64  // regen: last tick time (0 for instant items)
	LockUntilMs    int64  // item_use_recovery_ms after use
	Spent          int    // player's budget used after this use
}

// UseItem decides whether p may use itemID at nowMs (GDD §7.2) and, if so,
// charges the item's cost to p's per-war budget (Rules.ItemBudget) and
// returns the effect. Refused: unknown/disabled item, dead, Busy (attacking
// or stunned), within the previous use's item_use_recovery_ms, over budget,
// or a regen (tick_interval_ms > 0) while the same resource's regen slot is
// still running. Instant items do not use a slot. Deaths end regens without
// refunding the budget (OnKill). Idempotency is by the input seq (Task 7),
// not by request_id.
func (l *Ledger) UseItem(nowMs int64, p *Player, itemID string) (ItemEffect, error) {
	it := l.r.Master().Items[itemID]
	if it == nil || !it.Enabled || (it.Resource != "HP" && it.Resource != "PW") || it.Total <= 0 {
		return ItemEffect{}, ErrItem
	}
	switch {
	case !p.Alive:
		return ItemEffect{}, ErrDead
	case p.Busy:
		return ItemEffect{}, ErrBusy
	case nowMs < p.ItemLockUntilMs:
		return ItemEffect{}, ErrStiff
	case p.ItemSpent+it.Cost > l.r.ItemBudget:
		return ItemEffect{}, ErrBudget
	}
	regen := it.TickIntervalMs > 0 && it.TickAmount > 0
	slot, owed := &p.HPRegen, &p.owedHP
	if it.Resource == "PW" {
		slot, owed = &p.PwRegen, &p.owedPw
	}
	if regen {
		*owed += slot.settle(nowMs)
		if slot.Active() {
			return ItemEffect{}, ErrSlotBusy
		}
	}
	p.ItemSpent += it.Cost
	p.ItemLockUntilMs = nowMs + int64(l.cfg.ItemUseRecoveryMS)
	eff := ItemEffect{
		ItemID: it.ID, Resource: it.Resource, Total: it.Total,
		LockUntilMs: p.ItemLockUntilMs, Spent: p.ItemSpent,
	}
	if !regen {
		eff.Instant = it.Total
		return eff, nil
	}
	iv := int64(it.TickIntervalMs)
	ticks := int64((it.Total + it.TickAmount - 1) / it.TickAmount)
	*slot = Regen{
		ItemID: it.ID, Amount: it.TickAmount, IntervalMs: iv,
		NextMs: nowMs + iv, Left: it.Total, EndMs: nowMs + ticks*iv,
	}
	eff.TickAmount, eff.TickIntervalMs, eff.EndMs = it.TickAmount, it.TickIntervalMs, slot.EndMs
	return eff, nil
}

// ItemTick returns the HP and Pw regen due for p at nowMs; the server calls
// it once per tick and adds the amounts to combat (capped at the maxima).
// A dead player's regens end and yield nothing.
func (l *Ledger) ItemTick(nowMs int64, p *Player) (hp, pw int) {
	if !p.Alive {
		p.HPRegen, p.PwRegen = Regen{}, Regen{}
		p.owedHP, p.owedPw = 0, 0
		return 0, 0
	}
	hp = p.owedHP + p.HPRegen.settle(nowMs)
	pw = p.owedPw + p.PwRegen.settle(nowMs)
	p.owedHP, p.owedPw = 0, 0
	return hp, pw
}

// StopRegens ends p's HP and Pw item regens at once without refunding the
// budget (death, and a summon starting: a summon's body is not healed by
// items). Ticks not yet delivered are lost.
func (l *Ledger) StopRegens(p *Player) {
	p.HPRegen, p.PwRegen = Regen{}, Regen{}
	p.owedHP, p.owedPw = 0, 0
}
