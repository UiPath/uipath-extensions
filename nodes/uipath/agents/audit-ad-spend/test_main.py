import asyncio
import csv
import json
import time
from decimal import ROUND_HALF_UP, Decimal

import httpx
import pytest
from pydantic import ValidationError
from uipath.llm_client.utils.exceptions import (
    UiPathError,
    UiPathServiceUnavailableError,
)

import main

# A hand-seeded Google Ads search terms export: 20 rows meet the 50 USD target, 8 waste spend by the
# numbers, 4 waste it by intent only, and 28 are neither.
FIXTURE = """\
Search terms report
"December 1, 2026 - December 15, 2026"
Search term,Match type,Campaign,Ad group,Clicks,Impr.,Currency code,Cost,Conversions,Cost / conv.
emergency plumber austin,Phrase match,Plumbing - Search,Emergency,212,"3,410",USD,"1,204.50",30.00,40.15
24 hour plumber near me,Broad match,Plumbing - Search,Emergency,96,"1,637",USD,412.80,11.00,37.53
water heater installation austin,Exact match,Plumbing - Search,Water Heaters,74,905,USD,368.25,9.00,40.92
tankless water heater install,Phrase match,Plumbing - Search,Water Heaters,51,720,USD,289.10,6.00,48.18
drain cleaning service,Exact match,Plumbing - Search,Drains,63,811,USD,245.60,7.00,35.09
clogged drain plumber,Broad match,Plumbing - Search,Drains,40,512,USD,166.40,4.00,41.60
slab leak repair austin,Phrase match,Plumbing - Search,Leak Repair,38,402,USD,198.75,5.00,39.75
burst pipe repair,Broad match,Plumbing - Search,Leak Repair,29,377,USD,133.20,3.00,44.40
emergency plumbing round rock,Phrase match,Plumbing - Search,Emergency,22,260,USD,96.80,2.00,48.40
water heater replacement cost,Broad match,Plumbing - Search,Water Heaters,31,488,USD,141.30,3.50,40.37
sewer line repair,Exact match,Plumbing - Search,Drains,18,233,USD,88.40,2.00,44.20
leak detection service,Phrase match,Plumbing - Search,Leak Repair,25,301,USD,104.00,3.00,34.67
plumber cedar park,Broad match,Plumbing - Search,Emergency,17,245,USD,72.15,2.00,36.08
gas water heater repair,Exact match,Plumbing - Search,Water Heaters,20,266,USD,84.60,2.00,42.30
hydro jetting drain,Phrase match,Plumbing - Search,Drains,12,150,USD,47.90,1.00,47.90
toilet repair plumber,Broad match,Plumbing - Search,Emergency,14,199,USD,39.60,1.00,39.60
diy water heater install cost,Broad match,Plumbing - Search,Water Heaters,15,230,USD,60.00,2.00,30.00
garbage disposal installation,Exact match,Plumbing - Search,Drains,10,140,USD,10.10,0.33,30.61
water softener install austin,Phrase match,Plumbing - Search,Water Heaters,13,170,USD,45.50,1.00,45.50
acme plumbing,Exact match,Brand,Acme,88,640,USD,52.80,12.00,4.40
plumbing supply store,Broad match,Plumbing - Search,Emergency,34,610,USD,96.40,0.00,--
water heater parts,Broad match,Plumbing - Search,Water Heaters,28,455,USD,74.20,0.00,--
commercial plumbing contractor,Phrase match,Plumbing - Search,Emergency,19,280,USD,58.90,0.00,--
drain snake rental,Broad match,Plumbing - Search,Drains,22,340,USD,51.35,0.00,--
pipe leak sealant tape,Broad match,Plumbing - Search,Leak Repair,16,290,USD,40.00,0.00,--
plumber austin tx,Broad match,Plumbing - Search,Emergency,45,690,USD,230.40,2.00,115.20
water heater repair near me,Phrase match,Plumbing - Search,Water Heaters,33,470,USD,70.00,0.50,140.00
emergency drain service,Phrase match,Plumbing - Search,Drains,26,330,USD,312.75,3.00,104.25
plumber jobs austin,Broad match,Plumbing - Search,Emergency,14,380,USD,18.50,0.00,--
how to fix a leaky faucet yourself,Broad match,Plumbing - Search,Leak Repair,11,260,USD,12.30,0.00,--
free plumbing courses online,Broad match,Plumbing - Search,Emergency,8,190,USD,9.80,0.00,--
plumbing apprentice salary texas,Broad match,Plumbing - Search,Emergency,12,215,USD,14.25,0.00,--
acme plumbing reviews,Phrase match,Brand,Acme,20,150,USD,60.00,0.00,--
plumber near me open now,Broad match,Plumbing - Search,Emergency,9,140,USD,31.20,0.00,--
water heater leaking,Broad match,Plumbing - Search,Water Heaters,7,120,USD,24.80,0.00,--
kitchen sink clogged,Broad match,Plumbing - Search,Drains,6,98,USD,18.90,0.00,--
shower drain slow,Broad match,Plumbing - Search,Drains,5,88,USD,12.40,0.00,--
pipe burst emergency,Phrase match,Plumbing - Search,Leak Repair,10,132,USD,66.00,1.00,66.00
best plumber in austin,Broad match,Plumbing - Search,Emergency,16,260,USD,145.20,2.00,72.60
water heater installers near me,Phrase match,Plumbing - Search,Water Heaters,12,170,USD,88.80,1.00,88.80
main line clog,Broad match,Plumbing - Search,Drains,4,66,USD,15.60,0.00,--
leaking pipe under sink,Broad match,Plumbing - Search,Leak Repair,8,115,USD,27.30,0.00,--
emergency plumber georgetown tx,Phrase match,Plumbing - Search,Emergency,6,90,USD,22.10,0.00,--
hot water heater not working,Broad match,Plumbing - Search,Water Heaters,9,150,USD,55.00,1.00,55.00
rheem water heater installation,Phrase match,Plumbing - Search,Water Heaters,7,101,USD,33.75,0.00,--
roto rooter austin,Broad match,Plumbing - Search,Emergency,11,210,USD,38.40,0.00,--
sewer camera inspection,Exact match,Plumbing - Search,Drains,5,70,USD,19.95,0.00,--
water line repair,Broad match,Plumbing - Search,Leak Repair,9,128,USD,75.60,1.00,75.60
plumber pflugerville,Broad match,Plumbing - Search,Emergency,4,61,USD,11.20,0.00,--
gas leak plumber,Phrase match,Plumbing - Search,Leak Repair,6,84,USD,25.50,0.00,--
instant hot water dispenser install,Broad match,Plumbing - Search,Water Heaters,3,52,USD,9.15,0.00,--
bathtub drain repair,Broad match,Plumbing - Search,Drains,4,58,USD,14.40,0.00,--
plumbing company austin,Broad match,Plumbing - Search,Emergency,13,220,USD,96.00,1.50,64.00
low water pressure repair,Broad match,Plumbing - Search,Leak Repair,6,95,USD,17.85,0.00,--
water heater flush service,Phrase match,Plumbing - Search,Water Heaters,5,72,USD,21.00,0.00,--
outdoor faucet repair,Broad match,Plumbing - Search,Leak Repair,3,49,USD,8.70,0.00,--
sump pump installation,Broad match,Plumbing - Search,Drains,4,60,USD,16.25,0.00,--
plumber south austin,Broad match,Plumbing - Search,Emergency,8,118,USD,49.50,0.75,66.00
frozen pipe repair,Broad match,Plumbing - Search,Leak Repair,3,44,USD,12.90,0.00,--
drain cleaning near me,Phrase match,Plumbing - Search,Drains,7,104,USD,26.40,0.00,--
Total: Search terms,--,--,--,"1,366","19,711",USD,"5,894.45",120.58,48.88
Total: Account,--,--,--,"1,366","19,711",USD,"5,894.45",120.58,48.88
Total: Campaign,--,--,--,"1,366","19,711",USD,"5,894.45",120.58,48.88
Total: Other search terms,--,--,--,0,0,USD,0.00,0.00,--
"""
BUSINESS = (
    "Acme Plumbing repairs and installs plumbing for homeowners in Austin, Texas: emergency "
    "plumbing, water heaters, drain cleaning and leak repair. We do not sell parts or supplies, "
    "rent tools, hire through ads, or serve commercial clients."
)
FIXTURE_INPUT = {
    "report_csv": FIXTURE,
    "target_cpa": 50,
    "min_spend": 40,
    "business_description": BUSINESS,
    "protected_terms": ["acme"],
}
ON_TARGET = {
    "emergency plumber austin",
    "24 hour plumber near me",
    "water heater installation austin",
    "tankless water heater install",
    "drain cleaning service",
    "clogged drain plumber",
    "slab leak repair austin",
    "burst pipe repair",
    "emergency plumbing round rock",
    "water heater replacement cost",
    "sewer line repair",
    "leak detection service",
    "plumber cedar park",
    "gas water heater repair",
    "hydro jetting drain",
    "toilet repair plumber",
    "diy water heater install cost",
    "garbage disposal installation",
    "water softener install austin",
    "acme plumbing",
}
ZERO_CONVERSIONS = {
    "plumbing supply store",
    "water heater parts",
    "commercial plumbing contractor",
    "drain snake rental",
    "pipe leak sealant tape",
}
HIGH_CPA = {"plumber austin tx", "water heater repair near me", "emergency drain service"}
INTENT_ONLY = {
    "plumber jobs austin",
    "how to fix a leaky faucet yourself",
    "free plumbing courses online",
    "plumbing apprentice salary texas",
}
SEEDED_WASTE = ZERO_CONVERSIONS | HIGH_CPA | INTENT_ONLY


def script(monkeypatch, *answers):
    """Make the model return the given answers in order, and record each call."""
    calls = []
    queue = list(answers)

    async def ask(messages):
        calls.append(messages)
        return queue.pop(0)

    monkeypatch.setattr(main, "ask_model", ask)
    return calls


def ids_of(terms):
    report = main.parse_report(FIXTURE)
    return {row.term: row.id for row in report.rows if row.term in terms}


def reply(entries):
    return json.dumps({"irrelevant": entries})


async def run(**state):
    out = await main.graph.ainvoke(main.GraphInput(**state))
    return main.GraphOutput.model_validate(out).model_dump()


def recompute(report_csv):
    """An independent read of the fixture: cost, conversions and CPA per term, to the cent."""
    lines = list(csv.reader(report_csv.splitlines()))[3:]
    figures = {}
    for cells in lines:
        if cells[0].startswith("Total"):
            continue
        cost = Decimal(cells[7].replace(",", ""))
        conversions = Decimal(cells[8])
        cpa = (cost / conversions).quantize(Decimal("0.01"), ROUND_HALF_UP) if conversions else Decimal(0)
        figures[cells[0]] = (cost, conversions, cpa)
    return figures


def intent_reply():
    ids = ids_of(INTENT_ONLY | {"diy water heater install cost", "plumbing supply store"})
    return reply(
        [
            {"id": ids["plumber jobs austin"], "fragment": "jobs", "reason": "A job seeker."},
            {
                "id": ids["how to fix a leaky faucet yourself"],
                "fragment": "yourself",
                "reason": "Wants to do the repair alone.",
            },
            {"id": ids["free plumbing courses online"], "fragment": "free plumbing courses", "reason": "Wants free training."},
            {"id": ids["plumbing apprentice salary texas"], "fragment": "apprentice salary", "reason": "Career research."},
            {"id": ids["diy water heater install cost"], "fragment": "diy", "reason": "A do-it-yourself learner."},
            {"id": ids["plumbing supply store"], "fragment": "supply store", "reason": "Shops for parts we do not sell."},
        ]
    )


def test_fixture_input_fits_the_budget():
    assert len(json.dumps(FIXTURE_INPUT, ensure_ascii=False)) < 9_000


def test_parses_a_google_ads_export():
    report = main.parse_report(FIXTURE)
    assert len(report.rows) == 60
    assert report.skipped == 4
    assert report.currency == "USD"
    assert report.notes == ["Skipped 2 title line(s) above the header.", "Skipped 4 Total row(s)."]
    first = report.rows[0]
    assert (first.term, first.campaign, first.ad_group) == (
        "emergency plumber austin",
        "Plumbing - Search",
        "Emergency",
    )
    assert first.cost == Decimal("1204.50")
    disposal = next(row for row in report.rows if row.term == "garbage disposal installation")
    assert disposal.conversions == Decimal("0.33")
    assert disposal.cpa == Decimal("30.61")


def test_parses_a_microsoft_ads_report_and_prefers_qualified_conversions():
    text = (
        '"Report Name: Search query performance"\n'
        '"Report Time: 12/1/2026"\n'
        "\n"
        '"SearchQuery","CampaignName","AdGroupName","Spend","Conversions","ConversionsQualified"\n'
        '"pipe repair","Search","Leaks","25.50","0","1.5"\n'
        '"free pipes","Search","Leaks","30.00","0","0"\n'
        '"©2026 Microsoft Corporation. All rights reserved."'
    )
    report = main.parse_report(text)
    assert [(row.term, row.cost, row.conversions) for row in report.rows] == [
        ("pipe repair", Decimal("25.50"), Decimal("1.5")),
        ("free pipes", Decimal("30.00"), Decimal(0)),
    ]
    assert report.skipped == 1
    assert report.notes[-1].endswith("at line(s) 7.")


def test_a_term_that_starts_with_total_is_not_a_total_row():
    text = "Search term,Cost,Conversions\ntotal plumbing austin,10,1\nTotal,10,1\nTotal: Account,10,1\n"
    report = main.parse_report(text)
    assert [row.term for row in report.rows] == ["total plumbing austin"]
    assert report.skipped == 2


def test_parses_gaql_field_names_and_cost_micros():
    text = (
        "search_term_view.search_term,campaign.name,ad_group.name,metrics.cost_micros,metrics.conversions\n"
        "leak repair,Search,Leaks,12345678,0.25\n"
    )
    row = main.parse_report(text).rows[0]
    assert row.cost == Decimal("12.345678")
    assert row.conversions == Decimal("0.25")


def test_parses_a_bom_and_currency_in_the_header():
    text = "﻿Search Term,Amount Spent (EUR),Conversions\nlekreparatie,\"€1.234,56\",2\n"
    report = main.parse_report(text)
    assert report.currency == "EUR"
    assert report.rows[0].cost == Decimal("1234.56")


@pytest.mark.parametrize(
    ("text", "decimal_comma", "value"),
    [
        ("--", False, "0"),
        ("", False, "0"),
        ("$1,204.50", False, "1204.50"),
        ("1,637", False, "1637"),
        ("1.234", False, "1.234"),
        ("0.33", False, "0.33"),
        ("12,5", True, "12.5"),
        ("1.234,56", True, "1234.56"),
        ("1.234", True, "1234"),
        ("($25.00)", False, "-25.00"),
        ("(1.234,56 €)", True, "-1234.56"),
        ("1\N{NARROW NO-BREAK SPACE}234,56 €", True, "1234.56"),
    ],
)
def test_parse_number(text, decimal_comma, value):
    assert main.parse_number(text, decimal_comma) == Decimal(value)


def test_the_decimal_mark_is_read_from_the_whole_column():
    text = "Search term;Cost;Conversions\nleak repair;1.234;2\npipe repair;12,50;1\n"
    report = main.parse_report(text)
    assert [row.cost for row in report.rows] == [Decimal(1234), Decimal("12.50")]
    assert "Read the report as semicolon separated." in report.notes
    assert "Read the comma as the decimal mark in the cost column." in report.notes


def test_the_decimal_mark_is_decided_per_column():
    text = "Search term,Cost,Conversions\nleak repair,\"1,204.50\",\"1,5\"\n"
    row = main.parse_report(text).rows[0]
    assert (row.cost, row.conversions) == (Decimal("1204.50"), Decimal("1.5"))


def test_a_column_with_both_decimal_marks_fails():
    text = "Search term,Cost,Conversions\nleak repair,\"1,204.50\",1\npipe repair,\"12,50\",1\n"
    with pytest.raises(ValueError, match="the cost column mixes decimal marks, such as 1,204.50 and 12,50"):
        main.parse_report(text)


def test_a_malformed_cell_is_not_decimal_mark_evidence():
    text = "Search term,Cost,Conversions\nleak repair,10.25,1\npipe repair,\"draft12,34\",1\n"
    report = main.parse_report(text)
    assert [row.cost for row in report.rows] == [Decimal("10.25")]
    assert not any("mixes decimal marks" in note for note in report.notes)
    assert main.decimal_evidence(["10.25", "draft12,34"], "cost") is False
    assert main.decimal_evidence(["12,34", "draft10.25"], "cost") is True


def test_an_ambiguous_dot_value_is_noted():
    report = main.parse_report("Search term,Cost,Conversions\nleak repair,1.234,1\n")
    assert report.rows[0].cost == Decimal("1.234")
    assert any("such as 1.234" in note for note in report.notes)
    assert not any("such as 1.234" in note for note in main.parse_report(FIXTURE).notes)


def test_parses_a_tab_separated_export():
    text = "Search terms report\nSearch term\tCampaign\tCost\tConversions\nleak, slab\tSearch\t1,204.50\t3\n"
    report = main.parse_report(text)
    assert [(row.term, row.campaign, row.cost) for row in report.rows] == [
        ("leak, slab", "Search", Decimal("1204.50"))
    ]
    assert report.notes[0] == "Read the report as tab separated."


@pytest.mark.parametrize("value", ["n/a", "credit 25.00", "2x5", "1,2,3", "(-25.00)"])
def test_parse_number_rejects_text(value):
    with pytest.raises(ValueError):
        main.parse_number(value)


def test_report_rejects_an_accounting_credit():
    report = main.parse_report("Search term,Cost,Conversions\ncredit,(25.00),1\nspend,10,1\n")
    assert [row.cost for row in report.rows] == [Decimal(10)]


def test_a_report_without_the_needed_columns_fails():
    with pytest.raises(ValueError, match="no header row"):
        main.parse_report("Keyword,Clicks\nplumber,3\n")


def test_a_report_with_two_currencies_fails():
    text = "Search term,Currency code,Cost,Conversions\na,USD,1,0\nb,EUR,1,0\n"
    with pytest.raises(ValueError, match="mixes currencies"):
        main.parse_report(text)


async def test_fixture_flags_every_seeded_row_and_no_on_target_row(monkeypatch):
    calls = script(monkeypatch, intent_reply())
    out = await run(**FIXTURE_INPUT)
    assert len(calls) == 1
    flagged = {finding["search_term"]: finding for finding in out["findings"]}
    assert set(flagged) == SEEDED_WASTE
    assert not set(flagged) & ON_TARGET
    assert {term for term, f in flagged.items() if f["rule"] == "zero_conversions"} == ZERO_CONVERSIONS
    assert {term for term, f in flagged.items() if f["rule"] == "high_cpa"} == HIGH_CPA
    assert {term for term, f in flagged.items() if f["rule"] == "irrelevant_intent"} == INTENT_ONLY
    assert out["model_calls"] == 1
    assert out["rows_parsed"] == 60
    assert out["rows_skipped"] == 4
    assert out["baseline_source"] == "target_cpa"
    assert out["baseline_cpa"] == 50.0
    assert out["min_spend"] == 40.0
    assert out["currency"] == "USD"
    assert any("Did not flag 1 term(s)" in note for note in out["notes"])


async def test_every_money_figure_matches_a_recomputation(monkeypatch):
    script(monkeypatch, intent_reply())
    out = await run(**FIXTURE_INPUT)
    figures = recompute(FIXTURE)
    for finding in out["findings"]:
        cost, conversions, cpa = figures[finding["search_term"]]
        assert Decimal(str(finding["cost"])) == cost
        assert Decimal(str(finding["conversions"])) == conversions
        assert Decimal(str(finding["cpa"])) == cpa
    total = sum((cost for cost, _, _ in figures.values()), Decimal(0))
    flagged = sum((figures[f["search_term"]][0] for f in out["findings"]), Decimal(0))
    assert Decimal(str(out["total_cost"])) == total == Decimal("5894.45")
    assert Decimal(str(out["flagged_cost"])) == flagged
    assert Decimal(str(out["flagged_share"])) == (flagged / total * 100).quantize(Decimal("0.01"), ROUND_HALF_UP)
    assert out["findings"][0]["search_term"] == "emergency drain service"
    costs = [f["cost"] for f in out["findings"]]
    assert costs == sorted(costs, reverse=True)


async def test_actions_and_reasons(monkeypatch):
    script(monkeypatch, intent_reply())
    out = await run(**FIXTURE_INPUT)
    by_term = {finding["search_term"]: finding for finding in out["findings"]}
    assert by_term["plumber jobs austin"]["action"] == "add_negative_phrase"
    assert by_term["plumber jobs austin"]["negative_keyword"] == "jobs"
    assert by_term["plumber jobs austin"]["reason"] == (
        "Off-target intent: A job seeker. Spent 18.50 USD with no conversions."
    )
    supply = by_term["plumbing supply store"]
    assert (supply["rule"], supply["off_target_intent"], supply["action"], supply["negative_keyword"]) == (
        "zero_conversions",
        True,
        "add_negative_phrase",
        "supply store",
    )
    sealant = by_term["pipe leak sealant tape"]
    assert (sealant["action"], sealant["negative_keyword"]) == ("add_negative_exact", "pipe leak sealant tape")
    assert sealant["reason"] == "Spent 40.00 USD with no conversions, at or above the 40.00 USD floor."
    fractional = by_term["water heater repair near me"]
    assert (fractional["action"], fractional["negative_keyword"], fractional["cpa"]) == ("review", "", 140.0)
    assert fractional["reason"] == (
        "Cost per conversion 140.00 USD is above 100.00 USD, twice the 50.00 USD baseline."
    )


async def test_protected_terms_are_never_sent_or_flagged(monkeypatch):
    calls = script(monkeypatch, reply([]))
    out = await run(**FIXTURE_INPUT)
    sent = json.loads(calls[0][1].content)["terms"]
    assert not any("acme" in term["term"] for term in sent)
    assert "acme plumbing reviews" not in {f["search_term"] for f in out["findings"]}


async def test_without_a_business_description_no_model_is_called(monkeypatch):
    calls = script(monkeypatch)
    out = await run(**{**FIXTURE_INPUT, "business_description": "  "})
    assert calls == []
    assert out["model_calls"] == 0
    assert {f["search_term"] for f in out["findings"]} == ZERO_CONVERSIONS | HIGH_CPA
    assert "No business_description, so the intent check did not run." in out["notes"]


async def test_the_baseline_and_floor_come_from_the_report_when_not_given(monkeypatch):
    script(monkeypatch)
    out = await run(report_csv=FIXTURE)
    assert out["baseline_source"] == "report"
    assert out["baseline_cpa"] == 48.88
    assert out["min_spend"] == 97.76
    assert {f["search_term"] for f in out["findings"]} == {
        "plumber austin tx",
        "water heater repair near me",
        "emergency drain service",
    }


async def test_a_report_without_conversions_needs_a_target_or_floor(monkeypatch):
    script(monkeypatch)
    text = "Search term,Cost,Conversions\nleak,50,0\n"
    with pytest.raises(ValueError, match="give a target_cpa or a min_spend"):
        await run(report_csv=text)
    out = await run(report_csv=text, min_spend=20)
    assert [f["search_term"] for f in out["findings"]] == ["leak"]
    assert "The report has no conversions, so the high_cpa rule did not run." in out["notes"]


async def test_a_reply_with_a_digit_is_retried_once(monkeypatch):
    jobs = ids_of({"plumber jobs austin"})["plumber jobs austin"]
    calls = script(
        monkeypatch,
        reply([{"id": jobs, "fragment": "jobs", "reason": "Costs $5 a click."}]),
        "```json\n" + reply([{"id": jobs, "fragment": "jobs", "reason": "A job seeker."}]) + "\n```",
    )
    out = await run(**FIXTURE_INPUT)
    assert len(calls) == 2
    assert "digit or a currency sign" in calls[1][-1].content
    assert out["model_calls"] == 2


def assert_numbers_only(out, why):
    assert out["intent_check"] == "failed"
    assert {f["search_term"] for f in out["findings"]} == ZERO_CONVERSIONS | HIGH_CPA
    assert not any(f["off_target_intent"] for f in out["findings"])
    assert any(
        note.startswith("The intent check did not finish, so the findings come from the numbers only: ")
        and why in note
        for note in out["notes"]
    )


@pytest.mark.parametrize(
    ("entry", "problem"),
    [
        ({"id": 999, "fragment": "", "reason": "No."}, "not one of the terms sent"),
        ({"id": 29, "fragment": "salary", "reason": "No."}, "not part of its term"),
        ({"id": 29, "fragment": "", "reason": "Costs ten €."}, "digit or a currency sign"),
        ({"id": 29, "fragment": "", "reason": ""}, "reason for id 29 is missing"),
        ({"id": True, "fragment": "", "reason": "No."}, "not one of the terms sent"),
    ],
)
async def test_two_bad_replies_keep_the_number_findings(monkeypatch, entry, problem):
    calls = script(monkeypatch, reply([entry]), reply([entry]))
    out = await run(**FIXTURE_INPUT)
    assert len(calls) == 2
    assert out["model_calls"] == 2
    assert_numbers_only(out, problem)


async def test_a_reply_that_is_not_json_keeps_the_number_findings(monkeypatch):
    script(monkeypatch, "Sure, here you go", '{"other": []}')
    out = await run(**FIXTURE_INPUT)
    assert_numbers_only(out, 'needs an "irrelevant" list')


@pytest.mark.parametrize(
    ("error", "why"),
    [
        (TimeoutError(), "the model did not answer in time"),
        (
            UiPathServiceUnavailableError(
                "the LLM gateway is down",
                request=httpx.Request("POST", "https://gateway.invalid/llm"),
                response=httpx.Response(503),
            ),
            "the LLM gateway is down",
        ),
        (UiPathError("connection reset"), "UiPathError: connection reset"),
    ],
)
async def test_a_model_failure_keeps_the_number_findings(monkeypatch, error, why):
    async def fail(_messages):
        raise error

    monkeypatch.setattr(main, "ask_model", fail)
    out = await run(**FIXTURE_INPUT)
    assert out["model_calls"] == 1
    assert_numbers_only(out, why)


async def test_the_intent_check_has_one_deadline(monkeypatch):
    async def slow(_messages):
        await asyncio.sleep(5)
        return reply([])

    monkeypatch.setattr(main, "ask_model", slow)
    monkeypatch.setattr(main, "INTENT_DEADLINE_SECONDS", 0.05)
    started = time.monotonic()
    out = await run(**FIXTURE_INPUT)
    assert time.monotonic() - started < 2
    assert_numbers_only(out, "the model did not answer in time")


async def test_a_phrase_that_blocks_an_on_target_term_becomes_exact(monkeypatch):
    ids = ids_of({"plumber jobs austin", "free plumbing courses online"})
    script(
        monkeypatch,
        reply(
            [
                {"id": ids["plumber jobs austin"], "fragment": "plumber", "reason": "A job seeker."},
                {"id": ids["free plumbing courses online"], "fragment": "plumbing", "reason": "Free training."},
            ]
        ),
    )
    out = await run(**{**FIXTURE_INPUT, "protected_terms": ["acme plumbing"]})
    by_term = {f["search_term"]: f for f in out["findings"]}
    # "plumber" would block "emergency plumber austin"; "plumbing" overlaps the protected "acme plumbing".
    assert (by_term["plumber jobs austin"]["action"], by_term["plumber jobs austin"]["negative_keyword"]) == (
        "add_negative_exact",
        "plumber jobs austin",
    )
    assert by_term["free plumbing courses online"]["negative_keyword"] == "free plumbing courses online"
    assert any("Proposed an exact negative for 2 term(s)" in note for note in out["notes"])


async def test_a_phrase_that_blocks_a_converting_term_above_the_baseline_becomes_exact(monkeypatch):
    text = (
        "Search term,Cost,Conversions\n"
        "hot water heater not working,55,1\n"
        "water heater not working diy video,10,0\n"
    )
    script(monkeypatch, reply([{"id": 2, "fragment": "not working", "reason": "Wants a video."}]))
    out = await run(report_csv=text, target_cpa=50, business_description="Water heater repair.")
    # CPA 55 is above the 50 target but under twice it, so the term is converting and not flagged.
    assert [(f["search_term"], f["action"], f["negative_keyword"]) for f in out["findings"]] == [
        ("water heater not working diy video", "add_negative_exact", "water heater not working diy video")
    ]


async def test_the_high_cpa_note_names_protected_conversions(monkeypatch):
    script(monkeypatch)
    text = "Search term,Cost,Conversions\nacme plumbing,20,4\nleak,50,0\n"
    out = await run(report_csv=text, min_spend=20, protected_terms=["acme"])
    assert "Only protected terms have conversions, so the high_cpa rule did not run." in out["notes"]
    assert [f["search_term"] for f in out["findings"]] == ["leak"]


async def test_a_negative_keyword_keeps_the_term_as_written(monkeypatch):
    text = "Search term,Cost,Conversions\nMen's Plumbing JOBS,10,0\nleak repair,90,3\n"
    script(monkeypatch, reply([{"id": 1, "fragment": "men's plumbing jobs", "reason": "Job seeker."}]))
    out = await run(report_csv=text, business_description="Plumbing repair.")
    assert out["findings"][0]["negative_keyword"] == "Men's Plumbing JOBS"
    script(monkeypatch, reply([{"id": 1, "fragment": "MEN'S plumbing", "reason": "Job seeker."}]))
    out = await run(report_csv=text, business_description="Plumbing repair.")
    assert (out["findings"][0]["action"], out["findings"][0]["negative_keyword"]) == (
        "add_negative_phrase",
        "Men's Plumbing",
    )


async def test_the_report_baseline_leaves_out_protected_terms(monkeypatch):
    script(monkeypatch)
    out = await run(report_csv=FIXTURE, protected_terms=["acme"])
    # (5894.45 - 52.80 - 60.00) / (120.58 - 12) = 53.2478...
    assert out["baseline_cpa"] == 53.25
    assert out["min_spend"] == 106.5
    assert out["intent_check"] == "skipped"


async def test_input_over_the_job_cap_fails_clearly(monkeypatch):
    script(monkeypatch)
    report = FIXTURE + "\n" * (main.MAX_INPUT_CHARS - len(FIXTURE))
    with pytest.raises(ValueError, match="over the 10000 character cap"):
        await run(report_csv=report, protected_terms=["x" * 40] * 50)


def test_an_empty_report_is_rejected():
    with pytest.raises(ValidationError):
        main.GraphInput(report_csv="   ")


def test_output_schema_forbids_extra_properties():
    schema = main.GraphOutput.model_json_schema()
    assert schema["additionalProperties"] is False
    assert schema["$defs"]["Finding"]["additionalProperties"] is False


def test_three_decimal_comma_conversions_follow_the_other_column():
    report = main.parse_report("Search term;Cost;Conversions\na;10,00;0,125\nb;5,50;1\n")
    assert [row.conversions for row in report.rows] == [Decimal("0.125"), Decimal(1)]


def test_a_leading_zero_comma_is_a_decimal_comma():
    report = main.parse_report("Search term;Cost;Conversions\na;10;0,125\n")
    assert report.rows[0].conversions == Decimal("0.125")


def test_a_column_without_evidence_follows_a_semicolon_separator():
    report = main.parse_report("Search term;Cost;Conversions\na;1,234;2\n")
    assert report.rows[0].cost == Decimal("1.234")


def test_a_campaign_named_total_is_not_a_total_row():
    text = "Campaign,Search term,Cost,Conversions\nTotal,leak,10,1\nSearch,pipe,5,1\nTotal: Account,--,15,2\nSearch,Total,1,0\n"
    report = main.parse_report(text)
    assert [row.term for row in report.rows] == ["leak", "pipe"]
    assert report.skipped == 2


async def test_a_phrase_must_not_block_a_converting_review_row(monkeypatch):
    text = "Search term,Cost,Conversions\nplumber jobs,10,0\nplumber austin,300,2\nleak repair,40,1\n"
    script(monkeypatch, reply([{"id": 1, "fragment": "plumber", "reason": "Job seeker."}]))
    out = await run(report_csv=text, target_cpa=50, business_description="Plumbing repair.")
    by_term = {f["search_term"]: f for f in out["findings"]}
    assert by_term["plumber austin"]["action"] == "review"
    assert (by_term["plumber jobs"]["action"], by_term["plumber jobs"]["negative_keyword"]) == (
        "add_negative_exact",
        "plumber jobs",
    )


async def test_an_exact_negative_becomes_review_when_the_term_converts_in_another_row(monkeypatch):
    script(monkeypatch)
    text = "Search term,Campaign,Ad group,Cost,Conversions\nleak repair,S,A,60,0\nLeak Repair,S,A,30,2\n"
    out = await run(report_csv=text, target_cpa=50, min_spend=40)
    finding = out["findings"][0]
    assert (finding["search_term"], finding["rule"], finding["action"], finding["negative_keyword"]) == (
        "leak repair",
        "zero_conversions",
        "review",
        "",
    )
    assert finding["reason"].endswith("The same term converts in another row, so an exact negative would block it.")


@pytest.mark.parametrize("field", ["target_cpa", "min_spend"])
async def test_an_amount_that_rounds_to_zero_is_rejected(monkeypatch, field):
    script(monkeypatch)
    with pytest.raises(ValueError, match=f"{field} rounds to 0.00"):
        await run(report_csv="Search term,Cost,Conversions\nleak,50,0\n", **{field: 0.004})


async def test_a_zero_cost_row_is_not_a_zero_conversion_finding(monkeypatch):
    script(monkeypatch)
    out = await run(report_csv="Search term,Cost,Conversions\nfree click,0,0\nleak,50,0\n", min_spend=20)
    assert [f["search_term"] for f in out["findings"]] == ["leak"]


async def test_a_report_with_every_term_protected_returns_totals(monkeypatch):
    calls = script(monkeypatch)
    out = await run(
        report_csv="Search term,Cost,Conversions\nacme a,10,1\nacme b,5,0\n",
        protected_terms=["acme"],
        business_description="Plumbing repair.",
    )
    assert calls == []
    assert (out["findings"], out["total_cost"], out["min_spend"], out["intent_check"]) == ([], 15.0, 0.0, "skipped")
    assert "Every term is protected, so no term was judged." in out["notes"]


async def test_a_phrase_must_not_block_a_protected_row_without_conversions(monkeypatch):
    text = "Search term,Cost,Conversions\nacme plumbing jobs,10,0\nfree jobs board,10,0\nleak,40,1\n"
    script(monkeypatch, reply([{"id": 2, "fragment": "jobs", "reason": "Job seeker."}]))
    out = await run(
        report_csv=text, target_cpa=50, min_spend=40, business_description="Plumbing repair.", protected_terms=["acme"]
    )
    assert [(f["search_term"], f["action"], f["negative_keyword"]) for f in out["findings"]] == [
        ("free jobs board", "add_negative_exact", "free jobs board")
    ]


async def test_the_flagged_share_never_exceeds_one_hundred(monkeypatch):
    script(monkeypatch)
    rows = "".join(f"t{i},1005000,0\n" for i in range(3))
    text = "search_term_view.search_term,metrics.cost_micros,metrics.conversions\n" + rows
    out = await run(report_csv=text, min_spend=1)
    assert (out["total_cost"], out["flagged_cost"], out["flagged_share"]) == (3.03, 3.03, 100.0)
