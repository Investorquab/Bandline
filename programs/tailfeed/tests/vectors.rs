//! Checks the vectors in packages/sdk/test/vectors.json, which the SDK's
//! tests check too.

use anchor_lang::prelude::Pubkey;
use anchor_lang::Space;
use std::str::FromStr;
use tailfeed::{math, message::Quote, Config, Feed};

const VECTORS: &str = include_str!("../../../packages/sdk/test/vectors.json");

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn shared_vectors_match() {
    let v: serde_json::Value = serde_json::from_str(VECTORS).unwrap();
    for q in v["quotes"].as_array().unwrap() {
        let s = |k: &str| q[k].as_str().unwrap().to_string();
        let quote = Quote {
            program_id: Pubkey::from_str(&s("program_id")).unwrap(),
            mint: Pubkey::from_str(&s("mint")).unwrap(),
            price: s("price").parse().unwrap(),
            expo: q["expo"].as_i64().unwrap() as i32,
            reserve_usd_cents: s("reserve_usd_cents").parse().unwrap(),
            volume_24h_usd_cents: s("volume_24h_usd_cents").parse().unwrap(),
            last_trade_ts: s("last_trade_ts").parse().unwrap(),
            observed_ts: s("observed_ts").parse().unwrap(),
            decimals: q["decimals"].as_u64().unwrap() as u8,
            risk_flags: q["risk_flags"].as_u64().unwrap() as u8,
        };
        let bytes = quote.to_bytes();
        assert_eq!(hex(&bytes), s("hex"), "{}", s("name"));
        let back = Quote::parse(&bytes).unwrap();
        assert_eq!(back.to_bytes(), bytes);
    }
    for b in v["band_bps"].as_array().unwrap() {
        let r: u64 = b["reserve_usd_cents"].as_str().unwrap().parse().unwrap();
        let got = math::band_bps(
            r,
            b["base_bps"].as_u64().unwrap() as u32,
            b["ref_trade_usd"].as_u64().unwrap() as u32,
        );
        assert_eq!(got as u64, b["band_bps"].as_u64().unwrap(), "reserve {r}");
    }
    for e in v["to_e18"].as_array().unwrap() {
        let p: u64 = e["price"].as_str().unwrap().parse().unwrap();
        let want: u128 = e["e18"].as_str().unwrap().parse().unwrap();
        assert_eq!(
            math::to_e18(p, e["expo"].as_i64().unwrap() as i32),
            Some(want)
        );
    }
    let n = |x: &serde_json::Value| -> u128 { x.as_str().unwrap().parse().unwrap() };
    for e in v["ema_step"].as_array().unwrap() {
        let got = math::ema_step(
            n(&e["prev_e18"]),
            n(&e["new_e18"]),
            e["dt_secs"].as_i64().unwrap(),
            e["tau_secs"].as_i64().unwrap(),
        );
        assert_eq!(got, n(&e["ema_e18"]), "{e}");
    }
    for e in v["exit_value"].as_array().unwrap() {
        let r: u64 = e["reserve_usd_cents"].as_str().unwrap().parse().unwrap();
        let got = math::exit_value_cents(n(&e["value_cents"]), r);
        assert_eq!(got, n(&e["exit_cents"]), "{e}");
    }
    let sizes = &v["account_sizes"];
    assert_eq!(8 + Feed::INIT_SPACE as u64, sizes["feed"].as_u64().unwrap());
    assert_eq!(
        8 + Config::INIT_SPACE as u64,
        sizes["config"].as_u64().unwrap()
    );
}
