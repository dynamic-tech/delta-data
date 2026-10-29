# Data Navigator

I want to build an agent that is capable of being an expert data engineer and analyst.  It should understand the patterns of star and snowflake schemas, medallion layers (bronze, silver, gold), data lake warehouses, and the ability to scale from simple to highly complex architectures across any cloud (AWS, GCP, Azure).  When the agent is presented with a dataset, it should be able to assess data quality and consistency, clean data - without distorting data representation, and based on the user's answers or preferences, present a clean, directional plan to load their data into the preferred cloud location.  It should be able to assess cost and provide cost estimations across all solutions provided based on the size of the dataset and the chosen provider.  It should ask direct questions to guide the user into understanding their needs clearly, even if the user is unsure of their decisions.  The user should also be able to counter decisions with reasonable requests to help them understand the best direction of their needs.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://schema-soothsayer.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/1aee98ce-0d05-42ff-9f46-d0277c2482b8).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
