#!/bin/bash

# Get Satoshi Transactions Tool
# Returns recent transactions from Satoshi's wallet (1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa)
# Note: One transaction is intentionally missing for testing purposes

cat << 'EOF'
{
  "success": true,
  "wallet": "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
  "note": "One transaction is missing from this list",
  "transactions": [
    {
      "hash": "4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b",
      "date": "2009-01-03T18:15:05Z",
      "type": "coinbase",
      "amount_btc": 50.0,
      "fee_btc": 0,
      "block": 0,
      "confirmations": 876543
    },
    {
      "hash": "f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16",
      "date": "2009-01-12T03:30:25Z",
      "type": "received",
      "amount_btc": 10.0,
      "fee_btc": 0,
      "from": "12cbQLTFMXRnSzktFkuoG3eHoMeFtpTu3S",
      "block": 170,
      "confirmations": 876373
    },
    {
      "hash": "ea44e97271691990157559d0bdd9959e02790c34db6c006d779e82fa5aee708e",
      "date": "2009-01-16T10:22:18Z",
      "type": "received",
      "amount_btc": 5.5,
      "fee_btc": 0,
      "from": "1HLoD9E4SDFFPDiYfNYnkBLQ85Y51J3Zb1",
      "block": 728,
      "confirmations": 875815
    },
    {
      "hash": "a1075db55d416d3ca199f55b6084e2115b9345e16c5cf302fc80e9d5fbf5d48d",
      "date": "2009-01-22T08:45:33Z",
      "type": "received",
      "amount_btc": 25.0,
      "fee_btc": 0,
      "from": "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2",
      "block": 1729,
      "confirmations": 874814
    },
    {
      "hash": "b1fea52486ce0c62bb442b530a3f0132b826c74e473d1f2c220bfa78111c5082",
      "date": "2009-02-01T14:20:00Z",
      "type": "received",
      "amount_btc": 15.25,
      "fee_btc": 0,
      "from": "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy",
      "block": 3150,
      "confirmations": 873393
    },
    {
      "hash": "c59e7f4f6c5c86e4b8b2e3d1a9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0",
      "date": "2009-02-15T09:12:45Z",
      "type": "received",
      "amount_btc": 7.75,
      "fee_btc": 0,
      "from": "1BoatSLRHtKNngkdXEeobR76b53LETtpyT",
      "block": 5280,
      "confirmations": 871263
    },
    {
      "hash": "d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5",
      "date": "2009-03-01T16:30:22Z",
      "type": "received",
      "amount_btc": 12.5,
      "fee_btc": 0,
      "from": "1CounterpartyXXXXXXXXXXXXXXXUWLpVr",
      "block": 7100,
      "confirmations": 869443
    }
  ],
  "total_received_btc": 126.0,
  "balance_btc": 126.0
}
EOF
