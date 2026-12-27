import pytest

from app.services.scoring import (
    DeliveryInput,
    MatchState,
    apply_delivery,
    calculate_required_run_rate,
    calculate_run_rate,
    format_overs,
)


def make_state(**overrides) -> MatchState:
    defaults = dict(
        status="live",
        batting_team="Team A",
        bowling_team="Team B",
        total_overs=2,
        innings=1,
        runs=0,
        wickets=0,
        legal_balls=0,
    )
    defaults.update(overrides)
    return MatchState(**defaults)


def test_dot_single_double_triple_four_six():
    state = make_state()
    outcomes = [0, 1, 2, 3, 4, 6]
    expected_total = 0
    for idx, runs in enumerate(outcomes, start=1):
        res = apply_delivery(state, DeliveryInput(batter="A", bowler="B", batter_runs=runs))
        expected_total += runs
        assert res.delivery.is_legal_delivery is True
        assert res.delivery.over_number == 0
        assert res.delivery.delivery_number == idx
        assert res.delivery.total_runs == runs
        assert res.state.runs == expected_total
        assert res.state.legal_balls == idx
        state = res.state

    assert state.runs == 16
    assert state.legal_balls == 6
    assert format_overs(state.legal_balls) == "1.0"
    assert calculate_run_rate(state.runs, state.legal_balls) == 16.0
    assert res.over_completed is True


def test_input_state_is_not_mutated():
    state = make_state(runs=10, legal_balls=2)
    res = apply_delivery(state, DeliveryInput(batter="A", bowler="B", batter_runs=4))
    assert state.runs == 10
    assert state.legal_balls == 2
    assert res.state.runs == 14
    assert res.state.legal_balls == 3


def test_wides_do_not_count_as_legal_deliveries():
    state = make_state(runs=5, legal_balls=2)
    res = apply_delivery(
        state,
        DeliveryInput(batter="A", bowler="B", batter_runs=0, extras=2, extra_type="wide"),
    )
    assert res.delivery.is_legal_delivery is False
    assert res.delivery.total_runs == 2
    assert res.delivery.over_number == 0
    assert res.delivery.delivery_number == 3
    assert res.state.legal_balls == 2
    assert res.state.runs == 7
    assert res.over_completed is False
    # Run rate uses actual runs (7) and legal balls (2).
    assert calculate_run_rate(res.state.runs, res.state.legal_balls) == 21.0


def test_no_balls_with_and_without_bat_runs():
    state = make_state(runs=0, legal_balls=5)
    # No-ball + 4 off the bat on what would be the 6th ball does NOT end the over.
    res = apply_delivery(
        state,
        DeliveryInput(batter="A", bowler="B", batter_runs=4, extras=1, extra_type="no_ball"),
    )
    assert res.delivery.is_legal_delivery is False
    assert res.delivery.total_runs == 5
    assert res.delivery.over_number == 0
    assert res.delivery.delivery_number == 6
    assert res.state.legal_balls == 5
    assert res.over_completed is False

    # Re-bowled legal dot ends the over.
    res2 = apply_delivery(res.state, DeliveryInput(batter="A", bowler="B", batter_runs=0))
    assert res2.delivery.over_number == 0
    assert res2.delivery.delivery_number == 6
    assert res2.state.legal_balls == 6
    assert res2.over_completed is True

    # Next ball begins over 1 (0-based), delivery 1.
    res3 = apply_delivery(res2.state, DeliveryInput(batter="A", bowler="B", batter_runs=1))
    assert res3.delivery.over_number == 1
    assert res3.delivery.delivery_number == 1


def test_byes_and_leg_byes_are_legal():
    state = make_state()
    r1 = apply_delivery(
        state,
        DeliveryInput(batter="A", bowler="B", extras=2, extra_type="bye"),
    )
    assert r1.delivery.is_legal_delivery is True
    assert r1.delivery.batter_runs == 0
    assert r1.delivery.extras == 2
    assert r1.delivery.total_runs == 2
    assert r1.state.legal_balls == 1

    r2 = apply_delivery(
        r1.state,
        DeliveryInput(batter="A", bowler="B", extras=4, extra_type="leg_bye"),
    )
    assert r2.delivery.is_legal_delivery is True
    assert r2.delivery.total_runs == 4
    assert r2.state.runs == 6
    assert r2.state.legal_balls == 2


def test_wickets_and_all_out_ends_first_innings():
    state = make_state(runs=42, wickets=9, legal_balls=4)
    res = apply_delivery(
        state,
        DeliveryInput(
            batter="A",
            bowler="B",
            is_wicket=True,
            dismissal_type="bowled",
        ),
    )
    assert res.state.wickets == 10
    assert res.state.legal_balls == 5
    assert res.innings_completed is True
    assert res.match_completed is False
    assert res.state.status == "innings_break"
    assert res.state.target == 43
    assert res.state.first_innings_runs == 42
    assert res.state.first_innings_wickets == 10


def test_stumped_allowed_off_wide_but_bowled_rejected():
    state = make_state()
    res = apply_delivery(
        state,
        DeliveryInput(
            batter="A",
            bowler="B",
            extras=1,
            extra_type="wide",
            is_wicket=True,
            dismissal_type="stumped",
        ),
    )
    assert res.state.wickets == 1
    assert res.state.legal_balls == 0

    with pytest.raises(ValueError, match="not valid off a wide"):
        apply_delivery(
            state,
            DeliveryInput(
                batter="A",
                bowler="B",
                extras=1,
                extra_type="wide",
                is_wicket=True,
                dismissal_type="bowled",
            ),
        )


def test_second_innings_chase_win_defend_and_tie():
    # Chase win
    s_chase = make_state(
        innings=2,
        batting_team="Team B",
        bowling_team="Team A",
        runs=40,
        wickets=6,
        legal_balls=10,
        target=43,
    )
    win = apply_delivery(s_chase, DeliveryInput(batter="B", bowler="A", batter_runs=4))
    assert win.match_completed is True
    assert win.state.status == "completed"
    assert win.state.result == "Team B won by 4 wickets"

    # Defend win (last ball, short of target)
    s_defend = make_state(
        innings=2,
        batting_team="Team B",
        bowling_team="Team A",
        runs=40,
        wickets=6,
        legal_balls=11,
        target=43,
    )
    defended = apply_delivery(s_defend, DeliveryInput(batter="B", bowler="A", batter_runs=1))
    assert defended.match_completed is True
    assert defended.state.result == "Team A won by 1 run"

    # Tie (reaches target - 1 on last ball)
    tied = apply_delivery(s_defend, DeliveryInput(batter="B", bowler="A", batter_runs=2))
    assert tied.match_completed is True
    assert tied.state.result == "Match tied"


def test_run_rate_and_required_run_rate():
    assert calculate_run_rate(0, 0) == 0.0
    assert calculate_run_rate(15, 6) == 15.0
    assert calculate_run_rate(15, 10) == 9.0

    assert calculate_required_run_rate(10, None, 6, 20) is None
    assert calculate_required_run_rate(50, 50, 6, 20) == 0.0
    assert calculate_required_run_rate(40, 52, 6, 2) == 12.0
    assert calculate_required_run_rate(40, 52, 12, 2) is None


def test_invalid_inputs_raise():
    state = make_state()
    with pytest.raises(ValueError):
        apply_delivery(state, DeliveryInput(batter="A", bowler="B", batter_runs=-1))
    with pytest.raises(ValueError):
        apply_delivery(state, DeliveryInput(batter="A", bowler="B", batter_runs=1, extra_type="wide", extras=1))
    with pytest.raises(ValueError):
        apply_delivery(state, DeliveryInput(batter="A", bowler="B", is_wicket=True))
    with pytest.raises(ValueError):
        apply_delivery(state, DeliveryInput(batter="A", bowler="B", is_wicket=False, dismissal_type="bowled"))
    with pytest.raises(ValueError):
        apply_delivery(make_state(status="completed"), DeliveryInput(batter="A", bowler="B"))
